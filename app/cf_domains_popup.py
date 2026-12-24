"""Cloudflare Domains List Popup API (PMTA Pulse — reads Main App Postgres + talks to Cloudflare v4)."""

from __future__ import annotations

from typing import Any

import psycopg2.extras
import requests
from flask import jsonify, request

from app.db import get_source_conn
from app.security import admin_required, decrypt_source_secret, login_required

_CF_BASE = "https://api.cloudflare.com/client/v4"

import concurrent.futures
import re
import socket
from datetime import datetime, timezone

_REPUTATION_RANK = {
    "excellent": 5,
    "good": 4,
    "fair": 3,
    "poor": 2,
    "blacklisted": 1,
    "unknown": 0,
}

_TLD_TIER1 = {
    "com", "net", "org", "de", "nl", "se", "fr", "uk", "eu", "ch", "at", "be",
    "dk", "no", "fi", "ca", "au", "it", "es", "ie", "nz", "pt", "pl", "cz",
}
_TLD_TIER2 = {
    "io", "co", "biz", "info", "pro", "me", "us", "agency", "digital",
    "solutions", "cloud", "media", "services", "group", "tech", "consulting",
    "studio", "company", "network", "email", "news", "center", "global",
}
_TLD_TIER3_RISKY = {
    "xyz", "top", "click", "buzz", "mom", "shop", "cfd", "sbs", "monster",
    "fun", "online", "site", "space", "icu", "vip", "live", "store", "forum",
    "work", "life", "rest", "cyou", "bond", "quest", "beauty", "hair", "skin",
    "lol", "pics", "autos", "homes", "boats", "yachts", "makeup",
}
_DNSBL_ZONES = (
    ("Spamhaus DBL", "dbl.spamhaus.org", 45),
    ("SURBL", "multi.surbl.org", 30),
    ("URIBL", "multi.uribl.com", 25),
    ("SEM-URIRED", "urired.spameatingmonkey.net", 15),
)


def _extract_apex(raw: str) -> str:
    d = str(raw or "").strip().lower().rstrip(".")
    if not d or "." not in d:
        return d
    parts = [p for p in d.split(".") if p]
    if len(parts) >= 3 and parts[-1] in ("uk", "au", "nz", "za", "br", "jp") and parts[-2] in ("co", "com", "org", "net", "ac", "gov"):
        return ".".join(parts[-3:])
    return ".".join(parts[-2:]) if len(parts) >= 2 else d


def _label_from_score(score: int, dnsbl_hits: list[str]) -> str:
    if dnsbl_hits:
        return "blacklisted"
    if score >= 85:
        return "excellent"
    if score >= 70:
        return "good"
    if score >= 50:
        return "fair"
    return "poor"


def _parse_dt(raw: Any) -> datetime | None:
    if not raw:
        return None
    if isinstance(raw, datetime):
        return raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
    try:
        dt = datetime.fromisoformat(str(raw).strip().replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def _compute_baseline_rep(row: dict[str, Any]) -> dict[str, Any]:
    name = _extract_apex(str(row.get("name") or ""))
    parts = [p for p in name.split(".") if p]
    tld = parts[-1] if parts else ""
    sld = parts[0] if parts else name

    score = 72
    reasons: list[str] = []
    if tld in _TLD_TIER1:
        score += 12
        reasons.append(f".{tld} trusted TLD (+12)")
    elif tld in _TLD_TIER2:
        score += 4
        reasons.append(f".{tld} standard TLD (+4)")
    elif tld in _TLD_TIER3_RISKY:
        score -= 12
        reasons.append(f".{tld} high-scrutiny TLD (-12)")

    digits = sum(c.isdigit() for c in sld)
    hyphens = sld.count("-")
    if 4 <= len(sld) <= 22 and digits == 0 and hyphens == 0 and re.fullmatch(r"[a-z]+", sld):
        score += 4
        reasons.append("clean domain name (+4)")
    elif digits >= 4 or hyphens >= 2 or len(sld) > 32:
        score -= 6
        reasons.append("noisy digits/hyphens (-6)")

    cf_st = str(row.get("cf_status") or "").strip().lower()
    st_low = str(row.get("status") or "").strip().lower()
    is_ext = bool(row.get("is_external"))
    if cf_st == "active":
        score += 8
        reasons.append("CF Active (+8)")
    elif cf_st == "pending":
        score -= 4
        reasons.append("CF Pending (-4)")
    elif cf_st in ("invalid", "deleted") or st_low in ("moved", "deleted", "deactivated"):
        score -= 22
        reasons.append("Invalid/Deleted NS (-22)")
    elif is_ext:
        score += 2

    now = datetime.now(timezone.utc)
    exp_dt = _parse_dt(row.get("expires_at"))
    if exp_dt is not None:
        rem_days = (exp_dt - now).days
        if rem_days < 0:
            score -= 35
            reasons.append("Expired (-35)")
        elif rem_days <= 14:
            score -= 12
            reasons.append(f"Expiring in {rem_days}d (-12)")
        elif rem_days >= 180:
            score += 4
            reasons.append("Long expiry (+4)")

    created_dt = _parse_dt(row.get("created_at"))
    if created_dt is not None and max(0, (now - created_dt).days) >= 90:
        age_days = max(0, (now - created_dt).days)
        score += 4
        reasons.append(f"In system {age_days}d (+4)")

    spf_st = str(row.get("spf_status") or "").strip().lower()
    dmarc_st = str(row.get("dmarc_status") or "").strip().lower()
    if spf_st in ("pass", "valid", "ok", "softfail", "hardfail") or "v=spf1" in str(row.get("spf_record") or "").lower():
        score += 2
    if dmarc_st in ("reject", "quarantine", "none"):
        score += 2

    score = max(0, min(100, int(round(score))))
    label = _label_from_score(score, [])
    return {
        "score": score,
        "label": label,
        "rank": _REPUTATION_RANK.get(label, 0),
        "live_checked": False,
        "dnsbl_hits": [],
        "summary": "Baseline · " + ", ".join(reasons[:4]) if reasons else "Baseline estimate",
    }


def _enrich_rep(row: dict[str, Any]) -> dict[str, Any]:
    stored_score = row.get("reputation_score")
    stored_label = str(row.get("reputation_label") or "").strip().lower()
    details = row.get("reputation_details") if isinstance(row.get("reputation_details"), dict) else {}
    if stored_score is not None and stored_label:
        sc = max(0, min(100, int(stored_score)))
        hits = list(details.get("dnsbl_hits") or [])
        lbl = stored_label if stored_label in _REPUTATION_RANK else _label_from_score(sc, hits)
        return {
            "score": sc,
            "reputation": lbl,
            "reputation_rank": _REPUTATION_RANK.get(lbl, 0),
            "reputation_checked": True,
            "dnsbl_hits": hits,
            "reputation_summary": str(details.get("summary") or f"Score {sc}/100 ({lbl.title()})"),
        }
    base = _compute_baseline_rep(row)
    return {
        "score": base["score"],
        "reputation": base["label"],
        "reputation_rank": base["rank"],
        "reputation_checked": False,
        "dnsbl_hits": [],
        "reputation_summary": base["summary"],
    }


def _query_a_ips(qname: str, timeout: float = 2.0) -> list[str]:
    try:
        import dns.resolver  # type: ignore
        res = dns.resolver.Resolver(configure=True)
        res.timeout = timeout
        res.lifetime = timeout
        return [str(r) for r in res.resolve(qname, "A")]
    except Exception:
        try:
            old_to = socket.getdefaulttimeout()
            socket.setdefaulttimeout(timeout)
            try:
                infos = socket.getaddrinfo(qname, None, socket.AF_INET)
                return sorted({i[4][0] for i in infos if i and i[4]})
            finally:
                socket.setdefaulttimeout(old_to)
        except Exception:
            return []


def _query_resolves(domain: str, timeout: float = 2.0) -> bool:
    try:
        import dns.resolver  # type: ignore
        res = dns.resolver.Resolver(configure=True)
        res.timeout = timeout
        res.lifetime = timeout
        for rtype in ("NS", "A", "MX"):
            try:
                if res.resolve(domain, rtype):
                    return True
            except Exception:
                continue
        return False
    except Exception:
        return bool(_query_a_ips(domain, timeout=timeout))


def _is_dnsbl_hit(zone_host: str, ips: list[str]) -> bool:
    for ip in (ips or []):
        if not ip.startswith("127."):
            continue
        if "spamhaus" in zone_host and ip.startswith("127.255.255."):
            continue
        if "uribl" in zone_host and ip == "127.0.0.1":
            continue
        if "surbl" in zone_host and ip in ("127.0.0.1", "127.0.0.255"):
            continue
        return True
    return False


def _check_rep_live(row: dict[str, Any]) -> dict[str, Any]:
    base = _compute_baseline_rep(row)
    apex = _extract_apex(str(row.get("name") or ""))
    score = int(base["score"])
    reasons: list[str] = []
    dnsbl_hits: list[str] = []
    for bl_name, zone_host, penalty in _DNSBL_ZONES:
        if not apex or "." not in apex:
            break
        ips = _query_a_ips(f"{apex}.{zone_host}", timeout=2.0)
        if _is_dnsbl_hit(zone_host, ips):
            dnsbl_hits.append(bl_name)
            score -= penalty
            reasons.append(f"Listed on {bl_name} (-{penalty})")
    resolves = _query_resolves(apex, timeout=2.0) if apex else False
    if resolves:
        if not dnsbl_hits:
            score += 4
            reasons.append("0/4 DNSBLs clean (+4)")
    else:
        score -= 15
        reasons.append("No DNS NS/A records (-15)")
    score = max(0, min(100, int(round(score))))
    label = _label_from_score(score, dnsbl_hits)
    summary_parts = reasons + ([base["summary"].replace("Baseline · ", "")] if base.get("summary") else [])
    return {
        "score": score,
        "label": label,
        "dnsbl_hits": dnsbl_hits,
        "dnsbl_checked": len(_DNSBL_ZONES),
        "dns_resolves": resolves,
        "summary": " · ".join(p for p in summary_parts if p)[:260],
    }


def _refresh_cf_reputation(account_id: int = 0, domain_ids: list[int] | None = None) -> dict[str, Any]:
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if domain_ids:
                cur.execute(
                    """
                    SELECT id, name, provider, status, cf_status, expires_at, created_at,
                           COALESCE(is_external, FALSE) AS is_external, spf_status, spf_record, dmarc_status
                    FROM public.domains
                    WHERE id = ANY(%s)
                    ORDER BY id DESC
                    """,
                    ([int(x) for x in domain_ids if int(x) > 0],),
                )
            else:
                where = ["LOWER(COALESCE(provider,'')) = 'cloudflare'"]
                params: list[Any] = []
                if account_id > 0:
                    where.append("account_id = %s")
                    params.append(account_id)
                cur.execute(
                    f"""
                    SELECT id, name, provider, status, cf_status, expires_at, created_at,
                           COALESCE(is_external, FALSE) AS is_external, spf_status, spf_record, dmarc_status
                    FROM public.domains
                    WHERE {' AND '.join(where)}
                    ORDER BY id DESC LIMIT 400
                    """,
                    params,
                )
            targets = [dict(r) for r in (cur.fetchall() or [])]
    if not targets:
        return {"ok": True, "checked": 0, "blacklisted": 0, "excellent": 0, "good": 0}
    results: list[tuple[int, dict[str, Any]]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        futs = {pool.submit(_check_rep_live, row): int(row["id"]) for row in targets}
        for fut in concurrent.futures.as_completed(futs):
            did = futs[fut]
            try:
                results.append((did, fut.result()))
            except Exception:
                pass
    if results:
        with get_source_conn() as conn:
            with conn.cursor() as cur:
                for did, res in results:
                    cur.execute(
                        """
                        UPDATE public.domains
                        SET reputation_score = %s,
                            reputation_label = %s,
                            reputation_details = %s,
                            reputation_checked_at = NOW()
                        WHERE id = %s
                        """,
                        (
                            int(res["score"]),
                            str(res["label"]),
                            psycopg2.extras.Json({
                                "dnsbl_hits": res.get("dnsbl_hits") or [],
                                "dnsbl_checked": res.get("dnsbl_checked") or len(_DNSBL_ZONES),
                                "dns_resolves": bool(res.get("dns_resolves")),
                                "summary": res.get("summary") or "",
                            }),
                            did,
                        ),
                    )
    return {
        "ok": True,
        "checked": len(results),
        "blacklisted": sum(1 for _, r in results if r.get("label") == "blacklisted"),
        "excellent": sum(1 for _, r in results if r.get("label") == "excellent"),
        "good": sum(1 for _, r in results if r.get("label") == "good"),
    }



class _CFErr(Exception):
    pass


def _cf_req(method: str, path: str, token: str, *, params: dict | None = None, body: dict | None = None) -> Any:
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    resp = requests.request(method, f"{_CF_BASE}{path}", headers=headers, params=params, json=body, timeout=25)
    try:
        data = resp.json()
    except Exception:
        raise _CFErr(f"Cloudflare HTTP {resp.status_code}")
    if resp.status_code >= 400 or not data.get("success", True):
        errs = data.get("errors") or []
        msg = "; ".join(str(e.get("message") or e) for e in errs[:3]) if isinstance(errs, list) else str(errs)
        raise _CFErr(msg or f"Cloudflare HTTP {resp.status_code}")
    return data


def _cf_token(account_id: int = 0) -> tuple[int, str, str]:
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if account_id > 0:
                cur.execute(
                    "SELECT id, name, api_key_enc FROM public.dns_accounts WHERE id = %s AND LOWER(COALESCE(provider,'')) = 'cloudflare'",
                    (account_id,),
                )
            else:
                cur.execute(
                    "SELECT id, name, api_key_enc FROM public.dns_accounts WHERE LOWER(COALESCE(provider,'')) = 'cloudflare' ORDER BY id LIMIT 1"
                )
            row = cur.fetchone()
    if not row:
        raise _CFErr("No Cloudflare DNS account found in Main App")
    tok = decrypt_source_secret(row.get("api_key_enc") or "")
    if not tok:
        raise _CFErr(f"Cloudflare API token missing for {row.get('name')}")
    return int(row["id"]), str(row.get("name") or "Cloudflare"), tok


def _find_zone_id(domain: str, token: str) -> str:
    dom = str(domain or "").strip().lower().rstrip(".")
    data = _cf_req("GET", "/zones", token, params={"name": dom, "per_page": 5})
    for z in (data.get("result") or []):
        if str(z.get("name") or "").strip().lower() == dom:
            return str(z.get("id") or "")
    raise _CFErr(f"Zone {dom} not found in Cloudflare account")


def _load_cf_data(account_id: int = 0) -> dict[str, Any]:
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, name, provider, status
                FROM public.dns_accounts
                WHERE LOWER(COALESCE(provider, '')) = 'cloudflare'
                ORDER BY id
                """
            )
            accounts = [dict(r) for r in (cur.fetchall() or [])]

            where = ["LOWER(COALESCE(d.provider, '')) = 'cloudflare'"]
            params: list[Any] = []
            if account_id > 0:
                where.append("d.account_id = %s")
                params.append(account_id)

            cur.execute(
                f"""
                SELECT d.id, d.name, d.account_id,
                       COALESCE(da.name, 'Cloudflare') AS account_name,
                       COALESCE(d.status, 'active') AS status,
                       COALESCE(NULLIF(LOWER(d.cf_status), ''), LOWER(COALESCE(d.status, 'active'))) AS cf_status,
                       d.reputation_score,
                       COALESCE(d.reputation_label, '') AS reputation_label,
                       d.reputation_details,
                       d.reputation_checked_at,
                       d.created_at,
                       COALESCE(d.is_external, FALSE) AS is_external,
                       d.expires_at,
                       COALESCE(d.spf_status, '') AS spf_status,
                       COALESCE(d.spf_record, '') AS spf_record,
                       COALESCE(d.dmarc_status, '') AS dmarc_status,
                       d.mta_server_id,
                       COALESCE(s.name, '') AS server_name,
                       COALESCE(s.main_ip, '') AS server_ip
                FROM public.domains d
                LEFT JOIN public.dns_accounts da ON da.id = d.account_id
                LEFT JOIN public.mta_servers s ON s.id = d.mta_server_id
                WHERE {' AND '.join(where)}
                ORDER BY d.id DESC
                """,
                params,
            )
            dom_rows = cur.fetchall() or []

            cur.execute(
                """
                SELECT id, name, main_ip, host
                FROM public.mta_servers
                WHERE LOWER(COALESCE(status, 'active')) NOT IN ('inactive', 'deleted')
                ORDER BY id DESC
                """
            )
            servers = [
                {
                    "id": int(s["id"]),
                    "name": str(s.get("name") or f"#{s['id']}"),
                    "ip": str(s.get("main_ip") or s.get("host") or ""),
                }
                for s in (cur.fetchall() or [])
                if (s.get("main_ip") or s.get("host"))
            ]

    domains: list[dict[str, Any]] = []
    for r in dom_rows:
        exp = r.get("expires_at")
        domains.append({
            "id": int(r["id"]),
            "name": str(r.get("name") or "").strip().lower(),
            "account_id": int(r.get("account_id") or 0),
            "account_name": str(r.get("account_name") or "Cloudflare"),
            "status": str(r.get("status") or "active"),
            "cf_status": str(r.get("cf_status") or "active"),
            **_enrich_rep(dict(r)),
            "expires_at": exp.strftime("%Y-%m-%d") if hasattr(exp, "strftime") else (str(exp)[:10] if exp else ""),
            "spf_status": str(r.get("spf_status") or ""),
            "dmarc_status": str(r.get("dmarc_status") or ""),
            "server_id": int(r["mta_server_id"]) if r.get("mta_server_id") else None,
            "server_name": str(r.get("server_name") or ""),
            "server_ip": str(r.get("server_ip") or ""),
        })

    return {"ok": True, "accounts": accounts, "domains": domains, "servers": servers}


def _upsert_cf_record(zid: str, domain: str, token: str, *, rtype: str, name: str, content: str, proxied: bool) -> dict[str, Any]:
    fqdn = domain if name in ("@", "", domain) else (name if name.endswith("." + domain) else f"{name}.{domain}")
    fqdn = fqdn.lower().rstrip(".")
    existing = _cf_req("GET", f"/zones/{zid}/dns_records", token, params={"type": rtype, "name": fqdn, "per_page": 20}).get("result") or []
    payload: dict[str, Any] = {
        "type": rtype,
        "name": fqdn,
        "content": content,
        "ttl": 1,
    }
    if rtype in ("A", "AAAA", "CNAME"):
        payload["proxied"] = bool(proxied)
    if existing and rtype in ("A", "AAAA", "CNAME"):
        rid = existing[0]["id"]
        return _cf_req("PUT", f"/zones/{zid}/dns_records/{rid}", token, body=payload).get("result") or {}
    return _cf_req("POST", f"/zones/{zid}/dns_records", token, body=payload).get("result") or {}


def register_cf_popup_routes(bp) -> None:
    @bp.get("/cf-popup/domains")
    @login_required
    def api_pulse_cf_popup_domains():
        try:
            aid = int(request.args.get("account_id") or 0)
        except (TypeError, ValueError):
            aid = 0
        return jsonify(_load_cf_data(aid))

    @bp.post("/cf-popup/sync")
    @login_required
    def api_pulse_cf_popup_sync():
        data = request.get_json(silent=True) or {}
        try:
            aid = int(data.get("account_id") or 0)
        except (TypeError, ValueError):
            aid = 0
        try:
            real_aid, aname, token = _cf_token(aid)
            zones: list[dict[str, Any]] = []
            page = 1
            while page <= 20:
                resp = _cf_req("GET", "/zones", token, params={"page": page, "per_page": 50})
                batch = resp.get("result") or []
                zones.extend(batch)
                info = resp.get("result_info") or {}
                if page >= int(info.get("total_pages") or 1) or not batch:
                    break
                page += 1
            synced = 0
            with get_source_conn() as conn:
                with conn.cursor() as cur:
                    for z in zones:
                        dom = str(z.get("name") or "").strip().lower()
                        if not dom:
                            continue
                        cf_st = str(z.get("status") or "active").strip().lower()[:40]
                        ns_str = ", ".join(str(x) for x in (z.get("name_servers") or []) if x)[:500]
                        db_st = "active" if cf_st == "active" else "pending"
                        cur.execute(
                            """
                            INSERT INTO public.domains (name, registrar, status, provider, account_id, cf_status, name_servers)
                            VALUES (%s, 'cloudflare', %s, 'cloudflare', %s, %s, %s)
                            ON CONFLICT (name) DO UPDATE SET
                                provider = 'cloudflare',
                                account_id = EXCLUDED.account_id,
                                cf_status = EXCLUDED.cf_status,
                                status = EXCLUDED.status,
                                name_servers = CASE WHEN EXCLUDED.name_servers <> '' THEN EXCLUDED.name_servers ELSE public.domains.name_servers END
                            """,
                            (dom, db_st, real_aid, cf_st, ns_str),
                        )
                        synced += 1
            payload = _load_cf_data(aid)
            payload["synced"] = synced
            payload["account_name"] = aname
            return jsonify(payload)
        except _CFErr as exc:
            return jsonify({"ok": False, "error": str(exc)[:280]}), 400
        except Exception as exc:
            return jsonify({"ok": False, "error": str(exc)[:280]}), 500

    @bp.post("/cf-popup/check-reputation")
    @login_required
    def api_pulse_cf_popup_check_rep():
        data = request.get_json(silent=True) or {}
        try:
            aid = int(data.get("account_id") or 0)
        except (TypeError, ValueError):
            aid = 0
        raw_ids = data.get("domain_ids")
        dom_ids = [int(x) for x in raw_ids if str(x).isdigit() and int(x) > 0] if isinstance(raw_ids, list) else None
        try:
            rep_res = _refresh_cf_reputation(account_id=aid, domain_ids=dom_ids or None)
            payload = _load_cf_data(aid)
            payload["rep_result"] = rep_res
            return jsonify(payload)
        except Exception as exc:
            return jsonify({"ok": False, "error": str(exc)[:280]}), 500

    @bp.get("/cf-popup/dns")
    @login_required
    def api_pulse_cf_popup_dns_list():
        domain = str(request.args.get("domain") or "").strip().lower()
        try:
            aid = int(request.args.get("account_id") or 0)
        except (TypeError, ValueError):
            aid = 0
        if not domain:
            return jsonify({"ok": False, "error": "domain is required"}), 400
        try:
            real_aid, _aname, token = _cf_token(aid)
            zid = _find_zone_id(domain, token)
            recs = _cf_req("GET", f"/zones/{zid}/dns_records", token, params={"per_page": 100}).get("result") or []
            out = [
                {
                    "id": str(r.get("id") or ""),
                    "type": str(r.get("type") or ""),
                    "name": str(r.get("name") or ""),
                    "content": str(r.get("content") or ""),
                    "proxied": bool(r.get("proxied")),
                    "ttl": int(r.get("ttl") or 1),
                    "priority": r.get("priority"),
                }
                for r in recs
            ]
            return jsonify({"ok": True, "account_id": real_aid, "zone_id": zid, "domain": domain, "records": out})
        except _CFErr as exc:
            return jsonify({"ok": False, "error": str(exc)[:280]}), 400

    @bp.post("/cf-popup/dns")
    @login_required
    def api_pulse_cf_popup_dns_add():
        data = request.get_json(silent=True) or {}
        domain = str(data.get("domain") or "").strip().lower()
        rtype = str(data.get("type") or "A").strip().upper()
        name = str(data.get("name") or "@").strip()
        content = str(data.get("content") or "").strip()
        proxied = bool(data.get("proxied", False))
        try:
            aid = int(data.get("account_id") or 0)
        except (TypeError, ValueError):
            aid = 0
        if not domain or not content:
            return jsonify({"ok": False, "error": "domain and content are required"}), 400
        try:
            _aid, _aname, token = _cf_token(aid)
            zid = _find_zone_id(domain, token)
            rec = _upsert_cf_record(zid, domain, token, rtype=rtype, name=name, content=content, proxied=proxied)
            return jsonify({"ok": True, "record": rec})
        except _CFErr as exc:
            return jsonify({"ok": False, "error": str(exc)[:280]}), 400

    @bp.delete("/cf-popup/dns")
    @admin_required
    def api_pulse_cf_popup_dns_del():
        data = request.get_json(silent=True) or {}
        domain = str(data.get("domain") or request.args.get("domain") or "").strip().lower()
        record_id = str(data.get("record_id") or request.args.get("record_id") or "").strip()
        try:
            aid = int(data.get("account_id") or request.args.get("account_id") or 0)
        except (TypeError, ValueError):
            aid = 0
        if not domain or not record_id:
            return jsonify({"ok": False, "error": "domain and record_id are required"}), 400
        if not re.match(r"^[A-Za-z0-9_-]{8,64}$", record_id):
            return jsonify({"ok": False, "error": "Invalid record_id format"}), 400
        try:
            _aid, _aname, token = _cf_token(aid)
            zid = _find_zone_id(domain, token)
            _cf_req("DELETE", f"/zones/{zid}/dns_records/{record_id}", token)
            return jsonify({"ok": True, "deleted": record_id})
        except _CFErr as exc:
            return jsonify({"ok": False, "error": str(exc)[:280]}), 400

    @bp.post("/cf-popup/point-a")
    @login_required
    def api_pulse_cf_popup_point_a():
        data = request.get_json(silent=True) or {}
        domain = str(data.get("domain") or "").strip().lower()
        ip = str(data.get("ip") or "").strip()
        proxied = bool(data.get("proxied", True))
        try:
            aid = int(data.get("account_id") or 0)
        except (TypeError, ValueError):
            aid = 0
        if not domain or not ip:
            return jsonify({"ok": False, "error": "domain and server IP are required"}), 400
        try:
            _aid, _aname, token = _cf_token(aid)
            zid = _find_zone_id(domain, token)
            # Clean existing @, www, * A records first
            targets = {domain, f"www.{domain}", f"*.{domain}"}
            for rec in (_cf_req("GET", f"/zones/{zid}/dns_records", token, params={"type": "A", "per_page": 100}).get("result") or []):
                if str(rec.get("name") or "").strip().lower().rstrip(".") in targets:
                    try:
                        _cf_req("DELETE", f"/zones/{zid}/dns_records/{rec['id']}", token)
                    except Exception:
                        pass
            r_root = _upsert_cf_record(zid, domain, token, rtype="A", name="@", content=ip, proxied=proxied)
            r_www = None
            r_wild = None
            try:
                r_www = _upsert_cf_record(zid, domain, token, rtype="A", name="www", content=ip, proxied=proxied)
            except Exception:
                pass
            try:
                r_wild = _upsert_cf_record(zid, domain, token, rtype="A", name="*", content=ip, proxied=proxied)
            except Exception:
                pass
            if proxied:
                try:
                    _cf_req("PATCH", f"/zones/{zid}/settings/ssl", token, body={"value": "flexible"})
                except Exception:
                    pass
                try:
                    _cf_req("PATCH", f"/zones/{zid}/settings/ipv6", token, body={"value": "off"})
                except Exception:
                    pass
            return jsonify({"ok": True, "result": {"domain": domain, "ip": ip, "proxied": proxied, "root": r_root, "www": r_www, "wildcard": r_wild}})
        except _CFErr as exc:
            return jsonify({"ok": False, "error": str(exc)[:280]}), 400
