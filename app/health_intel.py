"""Pre-send IP Blacklist (DNSBL/RBL), rDNS/FCrDNS, and Domain DNS (SPF/DKIM/DMARC/MX) Health Engine.

Uses dnspython with short timeouts, parallel queries, and a 10-minute in-memory TTL cache.
"""

from __future__ import annotations

import ipaddress
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

import dns.exception
import dns.resolver
import dns.reversename


_CACHE_TTL = 600.0  # 10 minutes
_CACHE_LOCK = threading.Lock()
_IP_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_DOM_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}

# Major email IPv4 DNSBLs (ordered by deliverability importance)
RBL_ZONES: tuple[tuple[str, str], ...] = (
    ("zen.spamhaus.org", "Spamhaus ZEN"),
    ("b.barracudacentral.org", "Barracuda"),
    ("bl.spamcop.net", "SpamCop"),
    ("dnsbl.sorbs.net", "SORBS"),
    ("bl.mailspike.net", "Mailspike"),
    ("dnsbl-1.uceprotect.net", "UCEPROTECT-1"),
)

# Common DKIM selectors covering PowerMTA, Office 365, Google Workspace, and standard setups
DEFAULT_DKIM_SELECTORS: tuple[str, ...] = (
    "default",
    "selector1",
    "selector2",
    "mail",
    "dkim",
    "pmta",
    "s1",
    "s2",
    "k1",
    "google",
)

# Spamhaus returns 127.255.255.252/254/255 when queried through open/rate-limited public resolvers
_SPAMHAUS_ERROR_CODES = frozenset({"127.255.255.252", "127.255.255.254", "127.255.255.255"})

_SPF_LOOKUP_RE = re.compile(r"(?:^|\s)[+\-~?]?(include:|a(?::|/|\s|$)|mx(?::|/|\s|$)|ptr(?::|\s|$)|exists:|redirect=)", re.I)


def _resolver(timeout: float = 2.5) -> dns.resolver.Resolver:
    r = dns.resolver.Resolver(configure=True)
    r.timeout = timeout
    r.lifetime = timeout + 0.5
    return r


def _resolve_txt(name: str, timeout: float = 2.5) -> list[str]:
    try:
        ans = _resolver(timeout).resolve(name, "TXT")
        out: list[str] = []
        for rdata in ans:
            chunks = []
            for s in getattr(rdata, "strings", []) or []:
                chunks.append(s.decode("utf-8", errors="replace") if isinstance(s, bytes) else str(s))
            joined = "".join(chunks) if chunks else str(rdata).strip('"')
            if joined:
                out.append(joined)
        return out
    except Exception:
        return []


def _query_rbl(reversed_ip: str, zone: str, label: str) -> dict[str, Any]:
    qname = f"{reversed_ip}.{zone}"
    try:
        ans = _resolver(2.2).resolve(qname, "A")
        codes = [str(r) for r in ans]
        # Guard against Spamhaus open-resolver error codes (not a real listing!)
        if zone == "zen.spamhaus.org" and all(c in _SPAMHAUS_ERROR_CODES for c in codes):
            return {
                "zone": zone,
                "label": label,
                "status": "unverifiable",
                "listed": False,
                "codes": codes,
                "note": "Resolver rate-limited by Spamhaus (not a confirmed listing)",
            }
        return {
            "zone": zone,
            "label": label,
            "status": "listed",
            "listed": True,
            "codes": codes,
            "note": f"Listed ({', '.join(codes[:3])})",
        }
    except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer):
        return {"zone": zone, "label": label, "status": "clean", "listed": False, "codes": [], "note": "Clean"}
    except Exception as exc:
        return {
            "zone": zone,
            "label": label,
            "status": "timeout",
            "listed": False,
            "codes": [],
            "note": str(exc)[:80] or "Timeout",
        }


def _lookup_rdns(ip_str: str) -> dict[str, Any]:
    ptr = ""
    fcrdns_ok = False
    try:
        rev = dns.reversename.from_address(ip_str)
        ans = _resolver(2.5).resolve(rev, "PTR")
        ptrs = [str(r).rstrip(".") for r in ans]
        if ptrs:
            ptr = ptrs[0]
            # Verify forward-confirmed rDNS (A or AAAA matches ip_str)
            ip_obj = ipaddress.ip_address(ip_str)
            rtype = "AAAA" if ip_obj.version == 6 else "A"
            try:
                fwd = _resolver(2.5).resolve(ptr, rtype)
                fwd_ips = {str(ipaddress.ip_address(str(x))) for x in fwd}
                fcrdns_ok = str(ip_obj) in fwd_ips
            except Exception:
                fcrdns_ok = False
    except Exception:
        ptr = ""
        fcrdns_ok = False
    return {"ptr": ptr, "fcrdns_ok": fcrdns_ok}


def check_ip_health(ip: str, *, force: bool = False) -> dict[str, Any]:
    """Check rDNS/FCrDNS and major IPv4 RBLs for a single IP address (10-min cached)."""
    raw_ip = str(ip or "").strip()
    try:
        ip_obj = ipaddress.ip_address(raw_ip)
    except ValueError:
        return {
            "ip": raw_ip,
            "valid": False,
            "status": "unknown",
            "severity": "gray",
            "summary": "Invalid IP",
            "listed_on": [],
            "rbls": [],
            "ptr": "",
            "fcrdns_ok": False,
        }

    norm_ip = str(ip_obj)
    now = time.time()
    if not force:
        with _CACHE_LOCK:
            hit = _IP_CACHE.get(norm_ip)
            if hit and now - hit[0] < _CACHE_TTL:
                out = dict(hit[1])
                out["cached"] = True
                return out

    if ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_reserved:
        res = {
            "ip": norm_ip,
            "valid": True,
            "ip_version": ip_obj.version,
            "status": "private",
            "severity": "gray",
            "summary": "Private / non-routable IP",
            "listed_on": [],
            "rbls": [],
            "ptr": "",
            "fcrdns_ok": False,
            "checked_at": int(now),
            "cached": False,
        }
        return res

    rbl_results: list[dict[str, Any]] = []
    rdns_info = {"ptr": "", "fcrdns_ok": False}

    with ThreadPoolExecutor(max_workers=len(RBL_ZONES) + 1) as pool:
        ptr_fut = pool.submit(_lookup_rdns, norm_ip)
        rbl_futs = []
        if ip_obj.version == 4:
            rev_octets = ".".join(reversed(norm_ip.split(".")))
            for zone, label in RBL_ZONES:
                rbl_futs.append(pool.submit(_query_rbl, rev_octets, zone, label))
        rdns_info = ptr_fut.result()
        for fut in rbl_futs:
            rbl_results.append(fut.result())

    listed_on = [r["label"] for r in rbl_results if r.get("listed")]
    unverifiable = [r["label"] for r in rbl_results if r.get("status") == "unverifiable"]

    issues: list[str] = []
    if listed_on:
        issues.append(f"Listed on {', '.join(listed_on)}")
    if not rdns_info["ptr"]:
        issues.append("No rDNS/PTR record")
    elif not rdns_info["fcrdns_ok"]:
        issues.append(f"rDNS ({rdns_info['ptr']}) does not forward-confirm")

    if listed_on:
        status = "listed"
        severity = "red"
        summary = f"Blacklisted ({len(listed_on)}: {', '.join(listed_on[:2])})"
    elif not rdns_info["ptr"] or not rdns_info["fcrdns_ok"]:
        status = "warn"
        severity = "yellow"
        summary = issues[0] if issues else "rDNS warning"
    else:
        status = "clean"
        severity = "green"
        summary = f"Clean · rDNS OK"

    res = {
        "ip": norm_ip,
        "valid": True,
        "ip_version": ip_obj.version,
        "status": status,
        "severity": severity,
        "summary": summary,
        "issues": issues,
        "listed_on": listed_on,
        "unverifiable_rbls": unverifiable,
        "rbls": rbl_results,
        "ptr": rdns_info["ptr"],
        "fcrdns_ok": rdns_info["fcrdns_ok"],
        "checked_at": int(now),
        "cached": False,
    }
    with _CACHE_LOCK:
        _IP_CACHE[norm_ip] = (now, res)
    return res


def _check_spf(domain: str) -> dict[str, Any]:
    txts = _resolve_txt(domain)
    spfs = [t for t in txts if t.strip().lower().startswith("v=spf1")]
    if not spfs:
        return {"ok": False, "status": "missing", "record": "", "lookups": 0, "note": "No SPF record found"}
    if len(spfs) > 1:
        return {
            "ok": False,
            "status": "error",
            "record": spfs[0][:300],
            "lookups": len(_SPF_LOOKUP_RE.findall(spfs[0])),
            "note": f"Multiple SPF records ({len(spfs)}) — RFC 7208 permerror",
        }
    rec = spfs[0]
    lookups = len(_SPF_LOOKUP_RE.findall(rec))
    low = rec.lower()
    if "+all" in low:
        return {"ok": False, "status": "error", "record": rec[:300], "lookups": lookups, "note": "Insecure +all policy"}
    if lookups > 10:
        return {"ok": False, "status": "error", "record": rec[:300], "lookups": lookups, "note": f"{lookups} DNS lookups (max 10)"}
    return {"ok": True, "status": "valid", "record": rec[:300], "lookups": lookups, "note": f"Valid ({lookups}/10 lookups)"}


def _check_dmarc(domain: str) -> dict[str, Any]:
    txts = _resolve_txt(f"_dmarc.{domain}")
    recs = [t for t in txts if t.strip().lower().startswith("v=dmarc1")]
    if not recs:
        return {"ok": False, "status": "missing", "policy": "", "record": "", "note": "No DMARC record"}
    rec = recs[0]
    m = re.search(r"\bp\s*=\s*(none|quarantine|reject)\b", rec, re.I)
    policy = m.group(1).lower() if m else "unknown"
    return {"ok": True, "status": "valid", "policy": policy, "record": rec[:300], "note": f"p={policy}"}


def _check_mx(domain: str) -> dict[str, Any]:
    try:
        ans = _resolver(2.5).resolve(domain, "MX")
        hosts = sorted([(int(r.preference), str(r.exchange).rstrip(".")) for r in ans], key=lambda x: x[0])
        if hosts:
            return {
                "ok": True,
                "status": "valid",
                "records": [f"{p} {h}" for p, h in hosts[:5]],
                "note": hosts[0][1],
            }
    except Exception:
        pass
    return {"ok": False, "status": "missing", "records": [], "note": "No MX record"}


def _check_dkim(domain: str, selectors: tuple[str, ...] = DEFAULT_DKIM_SELECTORS) -> dict[str, Any]:
    found: list[dict[str, str]] = []
    for sel in selectors:
        qname = f"{sel}._domainkey.{domain}"
        # Check TXT (also follows CNAME for Office 365 selector1/selector2!)
        txts = _resolve_txt(qname, timeout=1.8)
        for t in txts:
            if "v=dkim1" in t.lower() or "p=" in t.lower():
                found.append({"selector": sel, "record": t[:160]})
                break
        if len(found) >= 2:
            break
    if found:
        sels = ", ".join(f["selector"] for f in found)
        return {"ok": True, "status": "valid", "selectors": found, "note": f"Found ({sels})"}
    return {
        "ok": False,
        "status": "not_found",
        "selectors": [],
        "note": "No common selector found (may use custom selector)",
    }


def check_domain_health(domain: str, *, force: bool = False) -> dict[str, Any]:
    """Check SPF, DKIM, DMARC, and MX DNS health for a sending domain (10-min cached)."""
    dom = str(domain or "").strip().lower().rstrip(".")
    if not dom or "." not in dom or " " in dom:
        return {
            "domain": dom,
            "valid": False,
            "status": "unknown",
            "severity": "gray",
            "summary": "Invalid domain",
        }

    now = time.time()
    if not force:
        with _CACHE_LOCK:
            hit = _DOM_CACHE.get(dom)
            if hit and now - hit[0] < _CACHE_TTL:
                out = dict(hit[1])
                out["cached"] = True
                return out

    with ThreadPoolExecutor(max_workers=4) as pool:
        f_spf = pool.submit(_check_spf, dom)
        f_dmarc = pool.submit(_check_dmarc, dom)
        f_mx = pool.submit(_check_mx, dom)
        f_dkim = pool.submit(_check_dkim, dom)
        spf = f_spf.result()
        dmarc = f_dmarc.result()
        mx = f_mx.result()
        dkim = f_dkim.result()

    issues: list[str] = []
    if not spf["ok"]:
        issues.append(f"SPF: {spf['note']}")
    if not dmarc["ok"]:
        issues.append("DMARC missing")
    if not dkim["ok"]:
        issues.append("DKIM selector not found")
    if not mx["ok"]:
        issues.append("MX missing")

    if not spf["ok"]:
        status = "broken"
        severity = "red"
        summary = f"SPF {spf['status']}"
    elif not dmarc["ok"] or not dkim["ok"] or not mx["ok"]:
        status = "warn"
        severity = "yellow"
        missing_parts = [p for p, ok in (("DKIM", dkim["ok"]), ("DMARC", dmarc["ok"]), ("MX", mx["ok"])) if not ok]
        summary = f"SPF OK · Missing {'/'.join(missing_parts)}"
    else:
        status = "healthy"
        severity = "green"
        summary = f"SPF + DKIM + DMARC ({dmarc['policy']})"

    res = {
        "domain": dom,
        "valid": True,
        "status": status,
        "severity": severity,
        "summary": summary,
        "issues": issues,
        "spf": spf,
        "dkim": dkim,
        "dmarc": dmarc,
        "mx": mx,
        "checked_at": int(now),
        "cached": False,
    }
    with _CACHE_LOCK:
        _DOM_CACHE[dom] = (now, res)
    return res


def batch_health_check(
    ips: list[str] | None = None,
    domains: list[str] | None = None,
    *,
    force: bool = False,
) -> dict[str, Any]:
    """Run parallel IP RBL + Domain DNS health checks (max 60 IPs + 60 domains per call)."""
    clean_ips: list[str] = []
    seen_ip: set[str] = set()
    for raw in ips or []:
        s = str(raw or "").strip()
        if s and s not in seen_ip:
            seen_ip.add(s)
            clean_ips.append(s)
            if len(clean_ips) >= 60:
                break

    clean_doms: list[str] = []
    seen_dom: set[str] = set()
    for raw in domains or []:
        s = str(raw or "").strip().lower().rstrip(".")
        if s and "." in s and s not in seen_dom:
            seen_dom.add(s)
            clean_doms.append(s)
            if len(clean_doms) >= 60:
                break

    ip_map: dict[str, dict[str, Any]] = {}
    dom_map: dict[str, dict[str, Any]] = {}

    with ThreadPoolExecutor(max_workers=12) as pool:
        ip_futs = {pool.submit(check_ip_health, ip, force=force): ip for ip in clean_ips}
        dom_futs = {pool.submit(check_domain_health, d, force=force): d for d in clean_doms}

        for fut in as_completed(ip_futs):
            orig = ip_futs[fut]
            try:
                ip_map[orig] = fut.result()
            except Exception as exc:
                ip_map[orig] = {"ip": orig, "status": "unknown", "severity": "gray", "summary": str(exc)[:100]}

        for fut in as_completed(dom_futs):
            orig = dom_futs[fut]
            try:
                dom_map[orig] = fut.result()
            except Exception as exc:
                dom_map[orig] = {"domain": orig, "status": "unknown", "severity": "gray", "summary": str(exc)[:100]}

    ip_counts = {
        "total": len(ip_map),
        "clean": sum(1 for v in ip_map.values() if v.get("severity") == "green"),
        "warn": sum(1 for v in ip_map.values() if v.get("severity") == "yellow"),
        "listed": sum(1 for v in ip_map.values() if v.get("severity") == "red"),
    }
    dom_counts = {
        "total": len(dom_map),
        "healthy": sum(1 for v in dom_map.values() if v.get("severity") == "green"),
        "warn": sum(1 for v in dom_map.values() if v.get("severity") == "yellow"),
        "broken": sum(1 for v in dom_map.values() if v.get("severity") == "red"),
    }

    return {
        "ips": ip_map,
        "domains": dom_map,
        "ip_summary": ip_counts,
        "domain_summary": dom_counts,
    }
