"""Owned test mailbox connectivity verification & Inbox/Promotions/Spam + Raw Header evidence checker via IMAP."""

from __future__ import annotations

import email
import imaplib
import poplib
import logging
import re
import ssl
from datetime import datetime, timezone
from email.header import decode_header
from email.utils import parsedate_to_datetime
from typing import Any

from app.security import decrypt_app_secret

log = logging.getLogger(__name__)

_SPAM_FOLDER_CANDIDATES = (
    "[Gmail]/Spam",
    "Junk",
    "Junk Email",
    "Junk E-mail",
    "Junk Mail",
    "Spam",
    "Spamordner",
    "Spamverdacht",
    "Bulk Mail",
    "Bulk",
    "INBOX.Spam",
    "INBOX.Junk",
)

_TRASH_FOLDER_CANDIDATES = (
    "[Gmail]/Trash",
    "[Google Mail]/Trash",
    "[Gmail]/Bin",
    "Trash",
    "INBOX.Trash",
    "Deleted",
    "Deleted Items",
    "Deleted Messages",
    "INBOX.Deleted",
    "INBOX.Deleted Items",
    "INBOX.Deleted Messages",
    "Bin",
    "Papierkorb",
    "INBOX.Papierkorb",
    "Gelöscht",
    "Geloescht",
    "Gel&APY-scht",
    "Gelöschte Elemente",
    "Papperskorg",
    "INBOX.Papperskorg",
    "Borttaget",
    "Corbeille",
    "INBOX.Corbeille",
)

_INBOX_FOLDER_CANDIDATES = ("INBOX", "Inbox")
_IMAP_UID_RE = re.compile(rb"\bUID\s+(\d+)", re.I)
_PMTA_UID_SUBJ_RE = re.compile(r"\bPT-\d+-\d+-[A-F0-9]{4,}\b", re.I)

_SPF_RE = re.compile(r"\bspf\s*=\s*(pass|fail|softfail|neutral|none|temperror|permerror)\b", re.I)
_DKIM_RE = re.compile(r"\bdkim\s*=\s*(pass|fail|none|neutral|temperror|permerror)\b", re.I)
_DMARC_RE = re.compile(r"\bdmarc\s*=\s*(pass|fail|none|bestguesspass|temperror|permerror)\b", re.I)
_ARC_RE = re.compile(r"\barc\s*=\s*(pass|fail|none)\b", re.I)
_DKIM_DOM_RE = re.compile(r"\bdkim\s*=\s*pass[^;]*\bheader\.(?:d|i)\s*=\s*@?([a-z0-9._-]+)", re.I)
_GM_LABELS_RE = re.compile(r"X-GM-LABELS\s*\(([^)]*)\)", re.I)
_SCL_RE = re.compile(r"\bSCL\s*:\s*(-?\d+)\b", re.I)
_BCL_RE = re.compile(r"\bBCL\s*:\s*(-?\d+)\b", re.I)
_SFV_RE = re.compile(r"\bSFV\s*:\s*([A-Z0-9_-]+)\b", re.I)
_CAT_RE = re.compile(r"\bCAT\s*:\s*([A-Z0-9_-]+)\b", re.I)
_NUM_RE = re.compile(r"(-?\d+(?:\.\d+)?)")
_INTERNALDATE_RE = re.compile(rb'INTERNALDATE\s+"([^"]+)"', re.I)


def _norm_ws(text: str) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip().lower()


def _parse_ts(val: Any) -> float | None:
    if val is None or val == "":
        return None
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, datetime):
        dt = val if val.tzinfo is not None else val.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    s = str(val).strip()
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except Exception:
        pass
    try:
        dt = parsedate_to_datetime(s)
        if dt is not None:
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.timestamp()
    except Exception:
        pass
    return None


def _extract_msg_ts(meta_part: Any, date_hdr: str) -> float | None:
    """Extract UTC unix timestamp from IMAP INTERNALDATE (preferred) or Date header."""
    if isinstance(meta_part, (bytes, bytearray)):
        m = _INTERNALDATE_RE.search(bytes(meta_part))
        if m:
            raw_idate = m.group(1).decode("ascii", errors="ignore").strip()
            for fmt in ("%d-%b-%Y %H:%M:%S %z", "%d-%b-%Y %H:%M:%S"):
                try:
                    dt = datetime.strptime(raw_idate, fmt)
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)
                    return dt.timestamp()
                except Exception:
                    continue
    return _parse_ts(date_hdr)


def _target_sent_ts(target: dict[str, Any]) -> float | None:
    for key in ("sent_at", "started_at", "created_at"):
        ts = _parse_ts(target.get(key))
        if ts is not None:
            return ts
    return None


_VADE_CLEAN_VALS = {"clean", "legit", "ham", "ok", "white", "whitelisted", "none"}
_VADE_WARN_TOKENS = (
    "commercial", "newsletter", "marketing", "social", "notification",
    "bulk", "graymail", "grey", "pub", "pce", "mce", "suspect", "bounce", "promo",
)
_VADE_THREAT_TOKENS = (
    "phish", "malware", "ransom", "malicious", "fraud", "scam",
    "virus", "trojan", "blacklist", "spam:high", "dce",
)


def classify_vade_level(
    score: int | None,
    verdict: str,
    status: str,
    malware: str,
) -> str:
    """Return normalized Vade severity: 'clean' | 'warn' | 'spam' | 'threat' | ''."""
    mal = str(malware or "").strip().lower()
    ver = str(verdict or "").strip().lower()
    st = str(status or "").strip().lower()
    if score is None and not ver and not st and not mal:
        return ""
    if mal and mal not in _VADE_CLEAN_VALS:
        return "threat"
    combined = f"{ver} {st}"
    if any(tok in combined for tok in _VADE_THREAT_TOKENS):
        return "threat"
    if score is not None and score >= 350:
        return "threat"
    if "spam" in combined or (score is not None and score >= 200):
        return "spam"
    if any(tok in combined for tok in _VADE_WARN_TOKENS) or (score is not None and score >= 100):
        return "warn"
    if ver in _VADE_CLEAN_VALS or st in _VADE_CLEAN_VALS or (score is not None and score < 100):
        return "clean"
    return "warn"


def parse_vade_headers(msg: email.message.Message | None = None, raw_headers: str = "") -> dict[str, Any]:
    """Parse Vade Secure (X-VadeSecure-*), RazorGate-Vade (X-RazorGate-Vade-*), and legacy Vade Retro (X-VR-*) headers."""
    if msg is None and raw_headers:
        try:
            msg = email.message_from_string(raw_headers)
        except Exception:
            msg = None

    def _get(name: str) -> str:
        if msg is not None:
            v = msg.get(name)
            if v is not None and str(v).strip():
                return str(v).strip()
        if raw_headers:
            m = re.search(rf"^{re.escape(name)}\s*:\s*([^\r\n]+)", raw_headers, re.I | re.M)
            if m:
                return m.group(1).strip()
        return ""

    v_score: int | None = None
    v_verdict = ""
    v_status = ""
    v_malware = ""
    v_dom = ""
    v_engine = ""

    # 1. Modern Vade Secure Cloud / OX / ISP headers (X-VadeSecure-*)
    vs_score_raw = _get("X-VadeSecure-Score")
    vs_verdict = _get("X-VadeSecure-Verdict")
    vs_status = _get("X-VadeSecure-Status")
    vs_malware = _get("X-VadeSecure-Malware")
    vs_dom = _get("X-VadeSecure-Dom")
    if any((vs_score_raw, vs_verdict, vs_status, vs_malware)):
        v_engine = "VadeSecure"
        if vs_score_raw:
            m = _NUM_RE.search(vs_score_raw)
            if m:
                try:
                    v_score = int(float(m.group(1)))
                except ValueError:
                    pass
        v_verdict = vs_verdict
        v_status = vs_status
        v_malware = vs_malware
        v_dom = vs_dom

    # 2. RazorGate + Vade Secure (e.g. Telia: X-RazorGate-Vade-Verdict: clean 0 / spam 300)
    rg_verdict = _get("X-RazorGate-Vade-Verdict")
    rg_class = _get("X-RazorGate-Vade-Classification")
    if not v_engine and (rg_verdict or rg_class):
        v_engine = "RazorGate-Vade"
        if rg_verdict:
            m_num = _NUM_RE.search(rg_verdict)
            if m_num:
                try:
                    v_score = int(float(m_num.group(1)))
                except ValueError:
                    pass
            word = re.sub(r"-?\d+(?:\.\d+)?", "", rg_verdict).strip()
            if word:
                v_verdict = word
        if rg_class:
            v_status = rg_class
            if not v_verdict:
                v_verdict = rg_class

    # 3. Legacy Vade Retro (X-VR-SPAMSCORE / X-VR-SPAMSTATE)
    vr_score = _get("X-VR-SPAMSCORE")
    vr_state = _get("X-VR-SPAMSTATE")
    if not v_engine and (vr_score or vr_state):
        v_engine = "VadeRetro"
        if vr_score:
            m_num = _NUM_RE.search(vr_score)
            if m_num:
                try:
                    v_score = int(float(m_num.group(1)))
                except ValueError:
                    pass
        if vr_state:
            v_status = vr_state
            v_verdict = vr_state.lower()

    v_level = classify_vade_level(v_score, v_verdict, v_status, v_malware)
    return {
        "vade_score": v_score,
        "vade_verdict": v_verdict,
        "vade_status": v_status,
        "vade_malware": v_malware,
        "vade_dom": v_dom,
        "vade_engine": v_engine,
        "vade_level": v_level,
    }


def _parse_spam_signals(msg: email.message.Message) -> dict[str, Any]:
    """Extract Microsoft Exchange SCL/BCL/SFV/CAT, Vade Secure headers, and ISP spam filter scores."""
    scl: int | None = None
    bcl: int | None = None
    sfv = ""
    cat = ""
    spam_score = ""
    spam_engine = ""

    # 1. Explicit Microsoft Exchange SCL header
    org_scl = str(msg.get("X-MS-Exchange-Organization-SCL") or "").strip()
    if org_scl:
        m = _NUM_RE.search(org_scl)
        if m:
            try:
                scl = int(float(m.group(1)))
            except ValueError:
                pass

    # 2. X-Forefront-Antispam-Report (contains SCL:1 / SCL:5 / SCL:9, SFV:NSPM / SPM, CAT:...)
    ff_all = "\n".join(str(x) for x in (msg.get_all("X-Forefront-Antispam-Report") or []))
    if ff_all:
        if scl is None:
            m = _SCL_RE.search(ff_all)
            if m:
                try:
                    scl = int(m.group(1))
                except ValueError:
                    pass
        m_sfv = _SFV_RE.search(ff_all)
        if m_sfv:
            sfv = m_sfv.group(1).upper()
        m_cat = _CAT_RE.search(ff_all)
        if m_cat:
            cat = m_cat.group(1).upper()
        spam_engine = "Microsoft EOP"

    # 3. X-Microsoft-Antispam (contains BCL:0..9, sometimes SCL)
    ms_all = "\n".join(str(x) for x in (msg.get_all("X-Microsoft-Antispam") or []))
    if ms_all:
        m_bcl = _BCL_RE.search(ms_all)
        if m_bcl:
            try:
                bcl = int(m_bcl.group(1))
            except ValueError:
                pass
        if scl is None:
            m_s = _SCL_RE.search(ms_all)
            if m_s:
                try:
                    scl = int(m_s.group(1))
                except ValueError:
                    pass
        if not spam_engine:
            spam_engine = "Microsoft EOP"

    # 4. Vade Secure / RazorGate-Vade / Legacy Vade Retro headers
    vade = parse_vade_headers(msg)
    if vade["vade_engine"]:
        if vade["vade_score"] is not None:
            spam_score = str(vade["vade_score"])
        spam_engine = vade["vade_engine"]

    # 5. Other ISP / SpamAssassin / Rspamd / Cloudmark / Proofpoint spam headers
    if not spam_score:
        for hdr_name, eng in (
            ("X-Spam-Score", "SpamAssassin"),
            ("X-Spam-Status", "SpamAssassin"),
            ("X-Rspamd-Score", "Rspamd"),
            ("X-VR-SPAMSCORE", "Vade/ISP"),
            ("X-Cloudmark-Score", "Cloudmark"),
            ("X-Proofpoint-Spam-Details", "Proofpoint"),
            ("X-CMAE-Score", "Cloudmark"),
            ("X-Barracuda-Spam-Score", "Barracuda"),
            ("X-IronPort-Anti-Spam-Result", "IronPort"),
        ):
            val = str(msg.get(hdr_name) or "").strip()
            if val:
                if not spam_engine:
                    spam_engine = eng
                m_sc = re.search(r"score\s*=\s*(-?\d+(?:\.\d+)?)", val, re.I) or _NUM_RE.search(val)
                if m_sc and not spam_score:
                    spam_score = m_sc.group(1)
                break

    return {
        "scl": scl,
        "bcl": bcl,
        "sfv": sfv,
        "cat": cat,
        "spam_score": spam_score,
        "spam_engine": spam_engine,
        "vade_score": vade["vade_score"],
        "vade_verdict": vade["vade_verdict"],
        "vade_status": vade["vade_status"],
        "vade_malware": vade["vade_malware"],
        "vade_dom": vade["vade_dom"],
        "vade_engine": vade["vade_engine"],
        "vade_level": vade["vade_level"],
        "forefront_report": ff_all[:900],
        "microsoft_antispam": ms_all[:600],
    }


def _assert_public_mail_host(host: str, port: int) -> None:
    import ipaddress as _ipa
    import socket as _sock
    h = str(host or "").strip().lower()
    if not h or h in ("localhost", "localhost.localdomain", "169.254.169.254"):
        raise ValueError("Blocked internal/loopback mail host")
    infos = _sock.getaddrinfo(h, int(port), proto=_sock.IPPROTO_TCP)
    if not infos:
        raise ValueError("Mail host resolved to no addresses")
    for info in infos:
        ip_obj = _ipa.ip_address(info[4][0].split("%")[0])
        if not ip_obj.is_global:
            raise ValueError(f"Blocked non-public mail host address ({ip_obj})")


def _open_imap(mailbox: dict[str, Any], timeout: int = 15) -> imaplib.IMAP4:
    from app.imap_proxy import open_imap_with_optional_proxy
    from app.pulse_raw_inspect import _resolve_mailbox_and_proxy

    host = str(mailbox.get("imap_host") or "").strip()
    port = int(mailbox.get("imap_port") or 993)
    if host:
        _assert_public_mail_host(host, port)
    use_ssl = bool(mailbox.get("imap_ssl", True))
    username = str(mailbox.get("imap_username") or mailbox.get("email") or "").strip()
    password = decrypt_app_secret(mailbox.get("imap_password_enc") or "")

    if not host:
        raise ValueError("IMAP host is not configured")
    if not username or not password:
        raise ValueError("IMAP username or password is not configured")

    proxy_cfg = None
    try:
        _, _, proxy_cfg, _ = _resolve_mailbox_and_proxy({"destination_email": mailbox.get("email") or ""})
    except Exception:
        proxy_cfg = None

    return open_imap_with_optional_proxy(
        host=host,
        port=port,
        use_ssl=use_ssl,
        username=username,
        password=password,
        proxy_cfg=proxy_cfg,
        timeout=timeout,
    )




def _open_pop3(mailbox: dict[str, Any], timeout: int = 15) -> poplib.POP3:
    host = str(mailbox.get("imap_host") or "").strip()
    use_ssl = bool(mailbox.get("imap_ssl", True))
    port = int(mailbox.get("imap_port") or (995 if use_ssl else 110))
    username = str(mailbox.get("imap_username") or mailbox.get("email") or "").strip()
    password = decrypt_app_secret(mailbox.get("imap_password_enc") or "")

    if not host:
        raise ValueError("POP3 host is not configured")
    if not username or not password:
        raise ValueError("POP3 username or password is not configured")

    _assert_public_mail_host(host, port)
    if use_ssl:
        try:
            ctx = ssl.create_default_context()
            conn: poplib.POP3 = poplib.POP3_SSL(host, port, context=ctx, timeout=timeout)
        except ssl.SSLError:
            ctx_relax = ssl.create_default_context()
            ctx_relax.check_hostname = False
            ctx_relax.verify_mode = ssl.CERT_NONE
            conn = poplib.POP3_SSL(host, port, context=ctx_relax, timeout=timeout)
    else:
        conn = poplib.POP3(host, port, timeout=timeout)
        try:
            conn.stls(context=ssl.create_default_context())
        except Exception:
            pass
    conn.user(username)
    conn.pass_(password)
    return conn


def _fetch_pop3_messages(
    conn: poplib.POP3,
    *,
    status_for_folder: str = "delivered_inbox",
    target_count: int = 1,
    exclude_message_ids: set[str] | None = None,
) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    try:
        total, _octets = conn.stat()
        total = int(total or 0)
    except Exception:
        return entries
    if total <= 0:
        return entries

    lookback = max(45, min(160, int(target_count or 1) * 3 + 35))
    start = max(1, total - lookback + 1)
    excl = exclude_message_ids or set()

    for seq in range(total, start - 1, -1):
        try:
            _resp, lines, _oct = conn.top(seq, 15)
            raw_bytes = b"\r\n".join(lines or [])
            hdr_only = raw_bytes.split(b"\r\n\r\n", 1)[0]
            raw_hdr_text = hdr_only.decode("utf-8", errors="replace")
            msg = email.message_from_bytes(hdr_only)
            mid_raw = str(msg.get("Message-ID") or "").strip()
            mid = mid_raw.lower()
            if mid and mid in excl:
                continue
            xid = str(msg.get("X-PMTA-Test-ID") or "").strip().lower()
            subj = _decode_hdr(msg.get("Subject")).strip()
            from_hdr = _decode_hdr(msg.get("From")).strip()
            rp_hdr = str(msg.get("Return-Path") or "").strip()
            date_hdr = str(msg.get("Date") or "").strip()
            msg_ts = _extract_msg_ts(b"", date_hdr)
            entries.append({
                "key": mid or f"INBOX::{seq}",
                "folder": "INBOX",
                "status_for_folder": status_for_folder,
                "meta_part": b"",
                "raw_hdr_text": raw_hdr_text,
                "msg": msg,
                "mid_raw": mid_raw,
                "mid": mid,
                "xid": xid,
                "subj": subj,
                "subj_low": subj.lower(),
                "subj_norm": _norm_ws(subj),
                "from_hdr": from_hdr,
                "from_low": from_hdr.lower(),
                "rp_hdr": rp_hdr,
                "rp_low": rp_hdr.lower(),
                "date_hdr": date_hdr,
                "msg_ts": msg_ts,
            })
        except Exception as exc:
            log.debug("POP3 TOP %s failed: %s", seq, exc)
            continue
    return entries


def _parse_folder_list(raw_list: list[bytes] | None) -> list[str]:
    folders: list[str] = []
    for raw in raw_list or []:
        text = raw.decode("utf-8", errors="replace") if isinstance(raw, bytes) else str(raw)
        m = re.search(r'"([^"]+)"\s*$', text)
        if m:
            folders.append(m.group(1))
        else:
            parts = text.split(" ")
            if parts:
                folders.append(parts[-1].strip('"'))
    return folders


def _detect_spam_folder(folders: list[str], configured: str = "") -> str:
    if configured and configured in folders:
        return configured
    lower_map = {f.lower(): f for f in folders}
    for cand in _SPAM_FOLDER_CANDIDATES:
        if cand.lower() in lower_map:
            return lower_map[cand.lower()]
    for f in folders:
        fl = f.lower()
        if "spam" in fl or "junk" in fl or "bulk" in fl:
            return f
    return configured or "Spam"


def test_mailbox_connectivity(mailbox: dict[str, Any]) -> dict[str, Any]:
    """Verify IMAP connectivity and discover Inbox & Spam/Junk folders."""
    proto = str(mailbox.get("protocol") or "imap").lower()
    if proto == "none":
        return {
            "ok": True,
            "folders": [],
            "detected_spam_folder": "",
            "message": "Receive-only mailbox (no IMAP/POP3 verification configured; tests will stop at SMTP acceptance).",
        }
    if proto == "pop3":
        try:
            conn = _open_pop3(mailbox, timeout=15)
            try:
                msg_count, _octets = conn.stat()
                return {
                    "ok": True,
                    "folders": ["INBOX"],
                    "inbox_messages": int(msg_count or 0),
                    "detected_spam_folder": "",
                    "message": f"Connected via POP3 ({int(msg_count or 0)} messages in INBOX).",
                }
            finally:
                try:
                    conn.quit()
                except Exception:
                    pass
        except Exception as exc:
            return {
                "ok": False,
                "folders": [],
                "detected_spam_folder": "",
                "message": f"POP3 connection failed: {str(exc)[:280]}",
            }
    try:
        conn = _open_imap(mailbox, timeout=15)
        try:
            typ, raw_folders = conn.list()
            folders = _parse_folder_list(raw_folders) if typ == "OK" else []
            inbox = str(mailbox.get("inbox_folder") or "INBOX")
            st, data = conn.select(f'"{inbox}"', readonly=True)
            msg_count = int(data[0]) if st == "OK" and data and data[0].isdigit() else 0
            spam_guess = _detect_spam_folder(folders, str(mailbox.get("spam_folder") or ""))
            return {
                "ok": True,
                "folders": folders[:40],
                "inbox_messages": msg_count,
                "detected_spam_folder": spam_guess,
                "message": f"Connected via IMAP ({len(folders)} folders, {msg_count} messages in {inbox}).",
            }
        finally:
            try:
                conn.logout()
            except Exception:
                pass
    except Exception as exc:
        return {
            "ok": False,
            "folders": [],
            "detected_spam_folder": "",
            "message": f"IMAP connection failed: {str(exc)[:280]}",
        }


def _decode_hdr(val: str | None) -> str:
    if not val:
        return ""
    parts = []
    try:
        decoded_items = decode_header(str(val))
    except Exception:
        return str(val)
    for chunk, enc in decoded_items:
        if isinstance(chunk, bytes):
            charset = (enc or "utf-8").strip().lower()
            if charset in ("", "unknown-8bit", "x-unknown", "default", "none"):
                charset = "utf-8"
            try:
                parts.append(chunk.decode(charset, errors="replace"))
            except (LookupError, UnicodeDecodeError):
                parts.append(chunk.decode("utf-8", errors="replace"))
        else:
            parts.append(str(chunk))
    return "".join(parts)


def _parse_auth_results(msg: email.message.Message) -> dict[str, str]:
    auth_headers = msg.get_all("Authentication-Results") or []
    arc_headers = msg.get_all("ARC-Authentication-Results") or []
    spf_headers = msg.get_all("Received-SPF") or []

    combined = "\n".join([str(h) for h in auth_headers] + [str(h) for h in arc_headers])
    spf_combined = "\n".join([str(h) for h in spf_headers])

    spf = ""
    m_spf = _SPF_RE.search(combined)
    if m_spf:
        spf = m_spf.group(1).lower()
    elif spf_combined:
        m2 = re.match(r"^\s*(pass|fail|softfail|neutral|none|temperror|permerror)\b", spf_combined, re.I)
        if m2:
            spf = m2.group(1).lower()

    dkim = ""
    m_dkim = _DKIM_RE.search(combined)
    if m_dkim:
        dkim = m_dkim.group(1).lower()

    dkim_domain = ""
    m_dd = _DKIM_DOM_RE.search(combined)
    if m_dd:
        dkim_domain = m_dd.group(1).lower()

    dmarc = ""
    m_dmarc = _DMARC_RE.search(combined)
    if m_dmarc:
        dmarc = m_dmarc.group(1).lower()

    arc = ""
    m_arc = _ARC_RE.search(combined)
    if m_arc:
        arc = m_arc.group(1).lower()

    return {
        "spf": spf or "none",
        "dkim": dkim or "none",
        "dkim_domain": dkim_domain,
        "dmarc": dmarc or "none",
        "arc": arc or "none",
        "authentication_results": (str(auth_headers[0]) if auth_headers else combined)[:1200],
        "received_spf": (str(spf_headers[0]) if spf_headers else "")[:500],
    }


def _detect_gmail_tab(meta_bytes: bytes, is_gmail: bool, folder: str) -> str:
    if not is_gmail:
        return ""
    fl = folder.lower()
    if "spam" in fl or "junk" in fl:
        return "Spam"
    meta_text = meta_bytes.decode("utf-8", errors="replace") if isinstance(meta_bytes, bytes) else str(meta_bytes)
    m = _GM_LABELS_RE.search(meta_text)
    if not m:
        return "Primary" if fl == "inbox" else ""
    labels = m.group(1).lower()
    if "promo" in labels or "promotions" in labels:
        return "Promotions"
    if "social" in labels:
        return "Social"
    if "updates" in labels or "notification" in labels:
        return "Updates"
    if "forums" in labels or "group" in labels:
        return "Forums"
    if "spam" in labels or "junk" in labels:
        return "Spam"
    if fl == "inbox":
        return "Primary"
    return ""


def _fetch_folder_messages(
    conn: imaplib.IMAP4,
    folder: str,
    *,
    status_for_folder: str,
    is_gmail: bool = False,
    max_recent: int = 120,
    target_count: int = 1,
    exclude_message_ids: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Fetch and parse headers (+ INTERNALDATE) for recent messages in `folder`, newest first."""
    entries: list[dict[str, Any]] = []
    eff_recent = max(int(max_recent or 120), min(int(target_count or 1) + 100, 600))
    try:
        st, data = conn.select(f'"{folder}"', readonly=True)
        if st != "OK":
            st, data = conn.select(folder, readonly=True)
        if st != "OK":
            return entries
        total = int(data[0]) if data and data[0].isdigit() else 0
        if total <= 0:
            return entries
        start = max(1, total - eff_recent + 1)
    except Exception as exc:
        log.debug("IMAP select error in folder %s: %s", folder, exc)
        return entries

    fetch_queries = (
        ["(INTERNALDATE X-GM-LABELS BODY.PEEK[HEADER])", "(INTERNALDATE BODY.PEEK[HEADER])", "(BODY.PEEK[HEADER])"]
        if is_gmail
        else ["(INTERNALDATE BODY.PEEK[HEADER])", "(BODY.PEEK[HEADER])"]
    )
    fetch_data: list[Any] = []
    chunk_hi = total
    while chunk_hi >= start:
        chunk_lo = max(start, chunk_hi - 79)
        seq_range = f"{chunk_lo}:{chunk_hi}"
        part = None
        for fq in fetch_queries:
            try:
                st, res = conn.fetch(seq_range, fq)
                if st == "OK" and res and any(isinstance(x, tuple) and len(x) >= 2 and isinstance(x[1], bytes) for x in res):
                    part = res
                    break
            except Exception as exc:
                log.debug("IMAP chunk fetch %s (%s) error in %s: %s", seq_range, fq, folder, exc)
        if part:
            fetch_data.extend(reversed(part))
        chunk_hi = chunk_lo - 1

    excl = exclude_message_ids or set()
    seq_idx = 0
    for item in fetch_data:
        if not isinstance(item, tuple) or len(item) < 2:
            continue
        meta_part, raw_hdr = item[0], item[1]
        if not isinstance(raw_hdr, bytes):
            continue
        seq_idx += 1
        try:
            raw_hdr_text = raw_hdr.decode("utf-8", errors="replace")
            msg = email.message_from_bytes(raw_hdr)
            mid_raw = str(msg.get("Message-ID") or "").strip()
            mid = mid_raw.lower()
            if mid and mid in excl:
                continue
            xid = str(msg.get("X-PMTA-Test-ID") or "").strip().lower()
            subj = _decode_hdr(msg.get("Subject")).strip()
            from_hdr = _decode_hdr(msg.get("From")).strip()
            rp_hdr = str(msg.get("Return-Path") or "").strip()
            date_hdr = str(msg.get("Date") or "").strip()
            msg_ts = _extract_msg_ts(meta_part, date_hdr)
            entries.append({
                "key": mid or f"{folder}::{seq_idx}",
                "folder": folder,
                "status_for_folder": status_for_folder,
                "meta_part": meta_part,
                "raw_hdr_text": raw_hdr_text,
                "msg": msg,
                "mid_raw": mid_raw,
                "mid": mid,
                "xid": xid,
                "subj": subj,
                "subj_low": subj.lower(),
                "subj_norm": _norm_ws(subj),
                "from_hdr": from_hdr,
                "from_low": from_hdr.lower(),
                "rp_hdr": rp_hdr,
                "rp_low": rp_hdr.lower(),
                "date_hdr": date_hdr,
                "msg_ts": msg_ts,
            })
        except Exception as exc:
            log.debug("Skipping malformed message in %s: %s", folder, exc)
            continue
    return entries


def _build_evidence(entry: dict[str, Any], matched_by: str, *, is_gmail: bool) -> dict[str, Any]:
    msg = entry["msg"]
    folder = entry["folder"]
    auth = _parse_auth_results(msg)
    spam_sig = _parse_spam_signals(msg)
    gmail_tab = _detect_gmail_tab(entry["meta_part"], is_gmail, folder)
    received_hops = [str(r).strip()[:400] for r in (msg.get_all("Received") or [])[:10]]
    return {
        "folder": folder,
        "gmail_tab": gmail_tab,
        "matched_by": matched_by,
        "message_id": entry["mid_raw"],
        "subject": entry["subj"][:260],
        "from": entry["from_hdr"][:220],
        "return_path": entry["rp_hdr"][:220],
        "reply_to": _decode_hdr(msg.get("Reply-To"))[:220],
        "x_mailer": str(msg.get("X-Mailer") or "")[:180],
        "date": entry["date_hdr"][:120],
        "spf": auth["spf"],
        "dkim": auth["dkim"],
        "dkim_domain": auth["dkim_domain"],
        "dmarc": auth["dmarc"],
        "arc": auth["arc"],
        "scl": spam_sig["scl"],
        "bcl": spam_sig["bcl"],
        "sfv": spam_sig["sfv"],
        "cat": spam_sig["cat"],
        "spam_score": spam_sig["spam_score"],
        "spam_engine": spam_sig["spam_engine"],
        "vade_score": spam_sig["vade_score"],
        "vade_verdict": spam_sig["vade_verdict"],
        "vade_status": spam_sig["vade_status"],
        "vade_malware": spam_sig["vade_malware"],
        "vade_dom": spam_sig["vade_dom"],
        "vade_engine": spam_sig["vade_engine"],
        "vade_level": spam_sig["vade_level"],
        "forefront_report": spam_sig["forefront_report"],
        "microsoft_antispam": spam_sig["microsoft_antispam"],
        "authentication_results": auth["authentication_results"],
        "received_spf": auth["received_spf"],
        "received_hops": received_hops,
        "raw_headers": entry["raw_hdr_text"][:18000],
        "verified_at": datetime.now(timezone.utc).isoformat(),
    }


def _match_entries_to_targets(
    entries: list[dict[str, Any]],
    targets: list[dict[str, Any]],
    *,
    is_gmail: bool = False,
    claimed_keys: set[str] | None = None,
) -> dict[str, dict[str, Any]]:
    """Match parsed IMAP entries across folders to targets in strict confidence tiers.

    Tier 1: Cryptographic / unique IDs (X-PMTA-Test-ID, Message-ID, Subject-UID)
    Tier 2: Exact Subject+From (preferring exact UPN) or IP+From, with timestamp guard
    Tier 3: Tight Sender-UPN fallback ONLY when target has NO sent_subject (never overrides a known Subject!)
    """
    matched: dict[str, dict[str, Any]] = {}
    if not entries or not targets:
        return matched
    used_keys = claimed_keys if claimed_keys is not None else set()

    # Precompute normalized target metadata
    tmeta: list[dict[str, Any]] = []
    by_msgid: dict[str, str] = {}
    by_uid: dict[str, str] = {}
    for t in targets:
        uid = str(t.get("test_uid") or "").strip()
        if not uid:
            continue
        mid = str(t.get("message_id") or "").strip().lower()
        if mid:
            by_msgid[mid] = uid
        by_uid[uid.lower()] = uid
        raw_subj = _decode_hdr(t.get("sent_subject") or "").strip()
        tmeta.append({
            "target": t,
            "uid": uid,
            "sent_subj": _norm_ws(raw_subj),
            "smtp_user": str(t.get("smtp_user") or "").strip().lower(),
            "send_dom": str(t.get("sending_domain") or "").strip().lower(),
            "send_ip": str(t.get("sending_ip") or "").strip(),
            "sent_ts": _target_sent_ts(t),
        })

    def _record(uid: str, entry: dict[str, Any], matched_by: str) -> None:
        used_keys.add(entry["key"])
        if entry["mid"]:
            used_keys.add(entry["mid"])
        ev = _build_evidence(entry, matched_by, is_gmail=is_gmail)
        status = entry["status_for_folder"]
        folder = entry["folder"]
        if status == "delivered_inbox":
            tab = ev.get("gmail_tab") or ""
            display_folder = f"{folder} ({tab})" if tab and tab != "Spam" else folder
        else:
            display_folder = folder
        matched[uid] = {
            "status": status,
            "folder": display_folder,
            "evidence": ev,
        }

    def _entry_claimed(e: dict[str, Any]) -> bool:
        return (e["key"] in used_keys) or bool(e["mid"] and e["mid"] in used_keys)

    def _ts_ok(entry_ts: float | None, sent_ts: float | None, skew_sec: float = 90.0) -> bool:
        if entry_ts is None or sent_ts is None:
            return True
        return entry_ts >= (sent_ts - skew_sec)

    # ── Tier 1: Exact unique IDs across ALL fetched folders (INBOX + Spam) ──
    for entry in entries:
        if _entry_claimed(entry):
            continue
        uid = None
        mby = ""
        if entry["xid"] and entry["xid"] in by_uid:
            uid = by_uid[entry["xid"]]
            mby = "X-PMTA-Test-ID"
        elif entry["mid"] and entry["mid"] in by_msgid:
            uid = by_msgid[entry["mid"]]
            mby = "Message-ID"
        else:
            for uid_low, uid_orig in by_uid.items():
                if uid_orig not in matched and uid_low in entry["subj_low"]:
                    uid = uid_orig
                    mby = "Subject-UID"
                    break
        if uid and uid not in matched:
            _record(uid, entry, mby)

    # ── Tier 2: Exact Subject+From (exact UPN first, then domain) & IP+From across ALL folders ──
    for require_upn in (True, False):
        for entry in entries:
            if _entry_claimed(entry):
                continue
            subj_norm = entry["subj_norm"]
            from_low = entry["from_low"]
            rp_low = entry["rp_low"]
            msg_ts = entry["msg_ts"]

            for tm in tmeta:
                uid = tm["uid"]
                if uid in matched:
                    continue
                if not _ts_ok(msg_ts, tm["sent_ts"], skew_sec=90.0):
                    continue
                smtp_user = tm["smtp_user"]
                send_dom = tm["send_dom"]
                exact_upn = bool(smtp_user and (smtp_user in from_low or smtp_user in rp_low))
                dom_match = bool(send_dom and send_dom != "pmta-test.local" and (send_dom in from_low or send_dom in rp_low))
                if require_upn and not exact_upn:
                    continue
                if not require_upn and not (exact_upn or dom_match):
                    continue

                sent_subj = tm["sent_subj"]
                if sent_subj and (subj_norm == sent_subj or (len(sent_subj) >= 4 and sent_subj in subj_norm)):
                    _record(uid, entry, "Subject+From")
                    break
                if tm["send_ip"] and tm["send_ip"] in subj_norm:
                    _record(uid, entry, "IP+From")
                    break

    # ── Tier 3: Tight Sender-UPN fallback ONLY when target has NO known sent_subject ──
    # Never match an email whose Subject contradicts a non-empty sent_subject from this test!
    for entry in entries:
        if _entry_claimed(entry):
            continue
        from_low = entry["from_low"]
        rp_low = entry["rp_low"]
        msg_ts = entry["msg_ts"]
        upn_hits = [
            tm for tm in tmeta
            if tm["uid"] not in matched
            and not tm["sent_subj"]
            and tm["smtp_user"]
            and (tm["smtp_user"] in from_low or tm["smtp_user"] in rp_low)
            and _ts_ok(msg_ts, tm["sent_ts"], skew_sec=30.0)
        ]
        if len(upn_hits) == 1:
            _record(upn_hits[0]["uid"], entry, "Sender-UPN")

    return matched


def _search_folder_for_tokens(
    conn: imaplib.IMAP4,
    folder: str,
    targets: list[dict[str, Any]],
    *,
    is_gmail: bool = False,
    max_recent: int = 120,
    exclude_message_ids: set[str] | None = None,
) -> dict[str, dict[str, Any]]:
    """Backward-compatible single-folder matcher delegating to tiered matching."""
    if not targets:
        return {}
    entries = _fetch_folder_messages(
        conn,
        folder,
        status_for_folder="delivered_inbox",
        is_gmail=is_gmail,
        max_recent=max_recent,
        target_count=len(targets),
        exclude_message_ids=exclude_message_ids,
    )
    matched = _match_entries_to_targets(entries, targets, is_gmail=is_gmail)
    return {uid: info["evidence"] for uid, info in matched.items()}


def verify_mailbox_deliveries(
    mailbox: dict[str, Any],
    targets: list[dict[str, Any]],
    *,
    exclude_message_ids: set[str] | None = None,
) -> dict[str, dict[str, Any]]:
    """Check Inbox, Spam/Junk, and other folders for a batch of test items sent to `mailbox`.

    Scans INBOX and Spam/Junk together before running lower-confidence fallbacks so a stale
    message in INBOX can never shadow an exact Subject+From match in Spam/Junk.

    Returns dict keyed by test_uid -> {status, folder, evidence}.
    """
    if not targets:
        return {}
    proto = str(mailbox.get("protocol") or "imap").lower()
    if proto == "none" or not mailbox.get("imap_host") or not mailbox.get("imap_password_enc"):
        return {}

    host_low = str(mailbox.get("imap_host") or "").lower()
    prov_low = str(mailbox.get("provider") or "").lower()
    is_gmail = "gmail" in host_low or prov_low == "gmail"
    excl = {str(m).strip().lower() for m in (exclude_message_ids or set()) if str(m).strip()}

    outcomes: dict[str, dict[str, Any]] = {}
    claimed_keys: set[str] = set()

    if proto == "pop3":
        try:
            conn = _open_pop3(mailbox, timeout=18)
            try:
                pop_entries = _fetch_pop3_messages(
                    conn,
                    status_for_folder="delivered_inbox",
                    target_count=len(targets),
                    exclude_message_ids=excl,
                )
                outcomes.update(
                    _match_entries_to_targets(
                        pop_entries,
                        targets,
                        is_gmail=False,
                        claimed_keys=claimed_keys,
                    )
                )
            finally:
                try:
                    conn.quit()
                except Exception:
                    pass
        except Exception as exc:
            log.warning("POP3 mailbox verification failed for %s: %s", mailbox.get("email"), exc)
        return outcomes

    try:
        conn = _open_imap(mailbox, timeout=18)
        try:
            typ, raw_folders = conn.list()
            folders = _parse_folder_list(raw_folders) if typ == "OK" else []

            inbox_folder = str(mailbox.get("inbox_folder") or "INBOX").strip() or "INBOX"
            spam_folder = _detect_spam_folder(folders, str(mailbox.get("spam_folder") or ""))

            # 1. Fetch INBOX + Spam/Junk folders together so exact matches across BOTH folders
            #    always win before any weaker fallback is considered.
            all_entries: list[dict[str, Any]] = []
            all_entries.extend(
                _fetch_folder_messages(
                    conn,
                    inbox_folder,
                    status_for_folder="delivered_inbox",
                    is_gmail=is_gmail,
                    target_count=len(targets),
                    exclude_message_ids=excl,
                )
            )

            spam_candidates: list[str] = []
            if spam_folder:
                spam_candidates.append(spam_folder)
            for f in folders:
                fl = f.lower()
                if any(k in fl for k in ("spam", "junk", "bulk")) and f not in spam_candidates:
                    spam_candidates.append(f)
            for sf in spam_candidates[:3]:
                if sf.lower() == inbox_folder.lower():
                    continue
                all_entries.extend(
                    _fetch_folder_messages(
                        conn,
                        sf,
                        status_for_folder="delivered_spam",
                        is_gmail=is_gmail,
                        target_count=len(targets),
                        exclude_message_ids=excl,
                    )
                )

            outcomes.update(
                _match_entries_to_targets(
                    all_entries,
                    targets,
                    is_gmail=is_gmail,
                    claimed_keys=claimed_keys,
                )
            )
            remaining = [t for t in targets if t["test_uid"] not in outcomes]

            # 2. Check All Mail / Archive (placement unknown) only for still-unmatched targets
            if remaining:
                other_folders = [
                    f for f in folders
                    if f.lower() in ("[gmail]/all mail", "all mail", "archive")
                ]
                for of in other_folders[:1]:
                    arch_entries = _fetch_folder_messages(
                        conn,
                        of,
                        status_for_folder="delivered_unknown",
                        is_gmail=is_gmail,
                        target_count=len(remaining),
                        exclude_message_ids=excl,
                    )
                    outcomes.update(
                        _match_entries_to_targets(
                            arch_entries,
                            remaining,
                            is_gmail=is_gmail,
                            claimed_keys=claimed_keys,
                        )
                    )
        finally:
            try:
                conn.logout()
            except Exception:
                pass
    except Exception as exc:
        log.warning("Mailbox verification failed for %s: %s", mailbox.get("email"), exc)

    return outcomes


def _parse_folders_with_flags(raw_list: list[bytes] | None) -> list[tuple[str, set[str]]]:
    """Parse IMAP LIST output into [(folder_name, {lowercase_flags}), ...]."""
    out: list[tuple[str, set[str]]] = []
    for raw in raw_list or []:
        text = raw.decode("utf-8", errors="replace") if isinstance(raw, bytes) else str(raw)
        flags: set[str] = set()
        fm = re.match(r"^\s*\(([^)]*)\)", text)
        if fm:
            flags = {tok.strip().lower() for tok in fm.group(1).split() if tok.strip()}
        nm = re.search(r'"([^"]+)"\s*$', text)
        if nm:
            name = nm.group(1)
        else:
            parts = text.rsplit(" ", 1)
            name = parts[-1].strip('"') if parts else ""
        if name:
            out.append((name, flags))
    return out


def _select_imap_folder(conn: imaplib.IMAP4, folder: str, *, readonly: bool = False) -> tuple[bool, int]:
    """Select an IMAP folder handling quoted/unquoted names cleanly."""
    for candidate in (f'"{folder}"', folder):
        try:
            st, data = conn.select(candidate, readonly=readonly)
            if st == "OK":
                cnt = int(data[0]) if data and data[0] and str(data[0].decode("ascii", "ignore") if isinstance(data[0], bytes) else data[0]).isdigit() else 0
                return True, cnt
        except Exception:
            continue
    return False, 0


def _norm_mid(mid: Any) -> str:
    s = str(mid or "").strip().lower()
    if s.startswith("<") and s.endswith(">") and len(s) > 2:
        s = s[1:-1].strip()
    return s


def _discover_cleanup_folders(
    folders_with_flags: list[tuple[str, set[str]]],
    mailbox: dict[str, Any],
    folders_scope: set[str],
) -> list[tuple[str, str]]:
    """Return ordered [(folder_name, category)] with inbox -> junk -> trash order."""
    ordered: list[tuple[str, str]] = []
    seen_low: set[str] = set()
    by_low = {name.lower(): (name, flags) for name, flags in folders_with_flags}

    def _add(name: str, cat: str) -> None:
        nm = str(name or "").strip()
        if not nm:
            return
        low = nm.lower()
        if low in seen_low:
            return
        seen_low.add(low)
        ordered.append((nm, cat))

    # 1. Inbox
    if "inbox" in folders_scope:
        inbox_cfg = str(mailbox.get("inbox_folder") or "INBOX").strip() or "INBOX"
        if inbox_cfg.lower() in by_low:
            _add(by_low[inbox_cfg.lower()][0], "inbox")
        else:
            _add(inbox_cfg, "inbox")

    # 2. Junk / Spam
    if "junk" in folders_scope:
        spam_cfg = str(mailbox.get("spam_folder") or "").strip()
        if spam_cfg:
            _add(by_low[spam_cfg.lower()][0] if spam_cfg.lower() in by_low else spam_cfg, "junk")
        for name, flags in folders_with_flags:
            if "\\junk" in flags:
                _add(name, "junk")
        for cand in _SPAM_FOLDER_CANDIDATES:
            if cand.lower() in by_low:
                _add(by_low[cand.lower()][0], "junk")
        for name, _flags in folders_with_flags:
            fl = name.lower()
            if any(k in fl for k in ("spam", "junk", "bulk", "skräp", "skrap", "indesirable", "indésirable")):
                _add(name, "junk")

    # 3. Trash (always LAST so anything moved to Trash from Inbox/Junk is also purged)
    if "trash" in folders_scope:
        for name, flags in folders_with_flags:
            if "\\trash" in flags:
                _add(name, "trash")
        for cand in _TRASH_FOLDER_CANDIDATES:
            if cand.lower() in by_low:
                _add(by_low[cand.lower()][0], "trash")
        for name, _flags in folders_with_flags:
            fl = name.lower()
            if any(k in fl for k in ("trash", "deleted", "papierkorb", "gelöscht", "geloescht", "gel&apy-scht", "papperskorg", "borttag", "corbeille", "/bin")):
                _add(name, "trash")

    return ordered


def delete_mailbox_test_emails(
    mailbox: dict[str, Any],
    targets: list[dict[str, Any]],
    *,
    folders_scope: tuple[str, ...] | list[str] = ("inbox", "junk", "trash"),
    include_all_pmta_markers: bool = False,
    max_recent: int = 450,
) -> dict[str, Any]:
    """Delete PMTA Pulse test emails matching `targets` from Inbox, Junk/Spam, and Trash via IMAP."""
    mb_id = int(mailbox.get("id") or 0)
    mb_email = str(mailbox.get("email") or "").strip()
    mb_label = str(mailbox.get("label") or mb_email)
    proto = str(mailbox.get("protocol") or "imap").strip().lower()
    scope_set = {str(x).strip().lower() for x in (folders_scope or ("inbox", "junk", "trash")) if str(x).strip()}
    if not scope_set:
        scope_set = {"inbox", "junk", "trash"}

    if proto == "none":
        return {
            "ok": False,
            "mailbox_id": mb_id,
            "email": mb_email,
            "label": mb_label,
            "deleted_total": 0,
            "by_category": {"inbox": 0, "junk": 0, "trash": 0},
            "folder_details": [],
            "error": "Receive-only mailbox (no IMAP configured).",
        }

    # Build match indexes from DB targets
    mid_set: set[str] = set()
    uid_tokens: set[str] = set()
    subj_targets: list[dict[str, Any]] = []

    for t in targets or []:
        t_uid = str(t.get("test_uid") or "").strip().lower()
        if t_uid:
            uid_tokens.add(t_uid)
        for raw_m in (t.get("message_id"), (t.get("mailbox_evidence") or {}).get("message_id") if isinstance(t.get("mailbox_evidence"), dict) else None):
            nm = _norm_mid(raw_m)
            if nm:
                mid_set.add(nm)

        ev = t.get("mailbox_evidence") if isinstance(t.get("mailbox_evidence"), dict) else {}
        subjs: set[str] = set()
        for raw_s in (t.get("sent_subject"), ev.get("subject")):
            ns = _norm_ws(raw_s)
            if len(ns) >= 3:
                subjs.add(ns)
        senders: set[str] = set()
        domains: set[str] = set()
        for raw_f in (t.get("smtp_user"), t.get("sending_domain"), ev.get("from"), ev.get("return_path")):
            fs = str(raw_f or "").strip().lower()
            if not fs:
                continue
            for em in re.findall(r"[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}", fs):
                senders.add(em)
                domains.add(em.rsplit("@", 1)[1])
            if "@" not in fs and "." in fs and " " not in fs:
                domains.add(fs.strip("<>"))
        ts = _target_sent_ts(t)
        if subjs and (senders or domains):
            subj_targets.append({
                "subjs": subjs,
                "senders": senders,
                "domains": domains,
                "ts": ts,
            })

    if not mid_set and not uid_tokens and not subj_targets and not include_all_pmta_markers:
        return {
            "ok": True,
            "mailbox_id": mb_id,
            "email": mb_email,
            "label": mb_label,
            "deleted_total": 0,
            "by_category": {"inbox": 0, "junk": 0, "trash": 0},
            "folder_details": [],
            "message": "No matching test items to delete.",
        }

    is_gmail = "gmail" in str(mailbox.get("imap_host") or "").lower() or str(mailbox.get("provider") or "").lower() == "gmail"
    by_cat = {"inbox": 0, "junk": 0, "trash": 0}
    folder_details: list[dict[str, Any]] = []
    total_deleted = 0

    if proto == "pop3":
        try:
            conn = _open_pop3(mailbox, timeout=20)
            try:
                total_n, _oct = conn.stat()
                total_n = int(total_n or 0)
                eff_recent = max(int(max_recent or 300), min(len(targets or []) * 3 + 100, 600))
                start_seq = max(1, total_n - eff_recent + 1)
                scanned = 0
                for seq in range(total_n, start_seq - 1, -1):
                    try:
                        _r, lines, _o = conn.top(seq, 0)
                        raw_hdr = b"\r\n".join(lines or [])
                        msg = email.message_from_bytes(raw_hdr)
                        scanned += 1
                        mid = _norm_mid(msg.get("Message-ID"))
                        xid = str(msg.get("X-PMTA-Test-ID") or "").strip().lower()
                        matched = False
                        if include_all_pmta_markers and xid:
                            matched = True
                        elif mid and mid in mid_set:
                            matched = True
                        elif xid and xid in uid_tokens:
                            matched = True
                        elif subj_targets:
                            s_norm = _norm_ws(_decode_hdr(msg.get("Subject")))
                            f_low = _decode_hdr(msg.get("From")).lower()
                            rp_low = str(msg.get("Return-Path") or "").lower()
                            for st_obj in subj_targets:
                                if s_norm in st_obj["subjs"] and (
                                    any(snd in f_low or snd in rp_low for snd in st_obj["senders"])
                                    or any(dom in f_low or dom in rp_low for dom in st_obj["domains"])
                                ):
                                    matched = True
                                    break
                        if matched:
                            conn.dele(seq)
                            total_deleted += 1
                            by_cat["inbox"] += 1
                    except Exception:
                        continue
                folder_details.append({"folder": "INBOX (POP3)", "category": "inbox", "scanned": scanned, "deleted": total_deleted})
            finally:
                try:
                    conn.quit()
                except Exception:
                    pass
            return {
                "ok": True,
                "mailbox_id": mb_id,
                "email": mb_email,
                "label": mb_label,
                "deleted_total": total_deleted,
                "by_category": by_cat,
                "folder_details": folder_details,
                "message": f"Deleted {total_deleted} test email(s) via POP3.",
            }
        except Exception as exc:
            return {
                "ok": False,
                "mailbox_id": mb_id,
                "email": mb_email,
                "label": mb_label,
                "deleted_total": total_deleted,
                "by_category": by_cat,
                "folder_details": folder_details,
                "error": f"POP3 delete failed: {str(exc)[:240]}",
            }

    try:
        conn = _open_imap(mailbox, timeout=20)
        try:
            typ, raw_folders = conn.list()
            folders_with_flags = _parse_folders_with_flags(raw_folders) if typ == "OK" else []
            cleanup_folders = _discover_cleanup_folders(folders_with_flags, mailbox, scope_set)
            trash_folder_for_gmail = next((f for f, cat in cleanup_folders if cat == "trash"), "")

            eff_recent = max(int(max_recent or 450), min(len(targets or []) * 4 + 150, 1200))
            hdr_queries = [
                "(INTERNALDATE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID X-PMTA-TEST-ID SUBJECT FROM RETURN-PATH DATE)])",
                "(BODY.PEEK[HEADER.FIELDS (MESSAGE-ID X-PMTA-TEST-ID SUBJECT FROM RETURN-PATH DATE)])",
                "(BODY.PEEK[HEADER])",
            ]

            for folder_name, category in cleanup_folders:
                ok_sel, msg_count = _select_imap_folder(conn, folder_name, readonly=False)
                if not ok_sel:
                    continue
                if msg_count <= 0:
                    folder_details.append({"folder": folder_name, "category": category, "scanned": 0, "deleted": 0})
                    continue

                # Fetch IMAP UIDs (newest eff_recent)
                uids: list[str] = []
                try:
                    st_u, data_u = conn.uid("SEARCH", None, "ALL")
                    if st_u == "OK" and data_u and data_u[0]:
                        raw_uids = data_u[0].decode("ascii", errors="ignore").split()
                        uids = [u for u in raw_uids if u.isdigit()][-eff_recent:]
                except Exception as exc:
                    log.debug("IMAP UID SEARCH failed in %s (%s): %s", folder_name, mb_email, exc)

                if not uids:
                    folder_details.append({"folder": folder_name, "category": category, "scanned": 0, "deleted": 0})
                    continue

                matched_uids: list[str] = []
                scanned = 0

                # Fetch headers in chunks of 80 UIDs
                for idx in range(0, len(uids), 80):
                    uid_chunk = uids[idx:idx + 80]
                    uid_csv = ",".join(uid_chunk)
                    part = None
                    for hq in hdr_queries:
                        try:
                            st_f, res_f = conn.uid("FETCH", uid_csv, hq)
                            if st_f == "OK" and res_f and any(isinstance(x, tuple) and len(x) >= 2 and isinstance(x[1], bytes) for x in res_f):
                                part = res_f
                                break
                        except Exception:
                            continue
                    if not part:
                        continue

                    for item in part:
                        if not isinstance(item, tuple) or len(item) < 2:
                            continue
                        meta_part, raw_hdr = item[0], item[1]
                        if not isinstance(raw_hdr, bytes):
                            continue
                        um = _IMAP_UID_RE.search(meta_part if isinstance(meta_part, bytes) else str(meta_part).encode("latin1", "ignore"))
                        if not um:
                            continue
                        msg_uid = um.group(1).decode("ascii")
                        scanned += 1
                        try:
                            msg = email.message_from_bytes(raw_hdr)
                            mid = _norm_mid(msg.get("Message-ID"))
                            xid = str(msg.get("X-PMTA-Test-ID") or "").strip().lower()
                            subj = _decode_hdr(msg.get("Subject")).strip()
                            subj_low = subj.lower()
                            subj_norm = _norm_ws(subj)
                            from_low = _decode_hdr(msg.get("From")).strip().lower()
                            rp_low = str(msg.get("Return-Path") or "").strip().lower()
                            date_hdr = str(msg.get("Date") or "").strip()
                            msg_ts = _extract_msg_ts(meta_part, date_hdr)
                        except Exception:
                            continue

                        is_hit = False
                        if mid and mid in mid_set:
                            is_hit = True
                        elif xid and xid in uid_tokens:
                            is_hit = True
                        elif include_all_pmta_markers and (xid.startswith("pt-") or _PMTA_UID_SUBJ_RE.search(subj)):
                            is_hit = True
                        elif uid_tokens and any(tok in subj_low for tok in uid_tokens):
                            is_hit = True
                        elif subj_norm and subj_targets:
                            hay_from = f"{from_low} {rp_low}"
                            for stgt in subj_targets:
                                if subj_norm not in stgt["subjs"]:
                                    continue
                                sender_ok = any(s in hay_from for s in stgt["senders"]) or any(d in hay_from for d in stgt["domains"])
                                if not sender_ok:
                                    continue
                                if stgt["ts"] is not None and msg_ts is not None:
                                    if not (stgt["ts"] - 300 <= msg_ts <= stgt["ts"] + 86400):
                                        continue
                                is_hit = True
                                break

                        if is_hit:
                            matched_uids.append(msg_uid)

                deleted_here = 0
                if matched_uids:
                    # Deduplicate preserving order
                    uniq_uids = list(dict.fromkeys(matched_uids))
                    for idx in range(0, len(uniq_uids), 50):
                        del_chunk = uniq_uids[idx:idx + 50]
                        del_csv = ",".join(del_chunk)
                        if is_gmail and category == "inbox" and trash_folder_for_gmail:
                            try:
                                conn.uid("COPY", del_csv, f'"{trash_folder_for_gmail}"')
                            except Exception:
                                pass
                        st_s = "NO"
                        for flag_cmd in ("+FLAGS.SILENT", "+FLAGS"):
                            try:
                                st_s, _ = conn.uid("STORE", del_csv, flag_cmd, r"(\Deleted)")
                                if st_s == "OK":
                                    break
                            except Exception:
                                continue
                        if st_s == "OK":
                            deleted_here += len(del_chunk)
                    if deleted_here > 0:
                        try:
                            conn.expunge()
                        except Exception as exc:
                            log.debug("IMAP expunge warning in %s (%s): %s", folder_name, mb_email, exc)

                by_cat[category] = by_cat.get(category, 0) + deleted_here
                total_deleted += deleted_here
                folder_details.append({
                    "folder": folder_name,
                    "category": category,
                    "scanned": scanned,
                    "deleted": deleted_here,
                })
        finally:
            try:
                conn.logout()
            except Exception:
                pass
        return {
            "ok": True,
            "mailbox_id": mb_id,
            "email": mb_email,
            "label": mb_label,
            "deleted_total": total_deleted,
            "by_category": by_cat,
            "folder_details": folder_details,
        }
    except Exception as exc:
        log.warning("Delete mailbox test emails failed for %s: %s", mb_email, exc)
        return {
            "ok": False,
            "mailbox_id": mb_id,
            "email": mb_email,
            "label": mb_label,
            "deleted_total": total_deleted,
            "by_category": by_cat,
            "folder_details": folder_details,
            "error": str(exc)[:260],
        }
