"""Read-only infrastructure discovery from mailflow_jm."""

from __future__ import annotations

import re
import threading
import time
from typing import Any

import psycopg2.extras

from app.db import get_source_conn, row_to_dict, rows_to_list


EXTRA_VMTA_TYPES = frozenset({"bulk", "global", "individual"})

# Short-lived thread-safe TTL cache for read-only source DB lookups (mailflow_jm).
# Always returns shallow dict copies so downstream callers can enrich/mutate safely.
_DISC_CACHE_LOCK = threading.Lock()
_DISC_CACHE: dict[tuple[Any, ...], tuple[float, Any]] = {}


def _disc_cache_get(key: tuple[Any, ...]) -> Any:
    now = time.monotonic()
    with _DISC_CACHE_LOCK:
        hit = _DISC_CACHE.get(key)
        if hit and hit[0] > now:
            val = hit[1]
            if isinstance(val, list):
                return [dict(x) if isinstance(x, dict) else x for x in val]
            if isinstance(val, dict):
                return dict(val)
            return val
    return None


def _disc_cache_set(key: tuple[Any, ...], val: Any, ttl: float) -> None:
    if isinstance(val, list):
        stored = [dict(x) if isinstance(x, dict) else x for x in val]
    elif isinstance(val, dict):
        stored = dict(val)
    else:
        stored = val
    with _DISC_CACHE_LOCK:
        _DISC_CACHE[key] = (time.monotonic() + float(ttl), stored)


def invalidate_discovery_cache(prefix: str | None = None) -> None:
    with _DISC_CACHE_LOCK:
        if not prefix:
            _DISC_CACHE.clear()
        else:
            for k in [k for k in _DISC_CACHE if k and k[0] == prefix]:
                _DISC_CACHE.pop(k, None)


def ip_to_hostname_token(ip: str) -> str:
    ip = (ip or "").strip().lower()
    if not ip:
        return ""
    if ":" in ip:
        token = ip.replace("::", "-").replace(":", "-")
        token = re.sub(r"-+", "-", token).strip("-")
    else:
        token = ip.replace(".", "-")
    return token[:63]


def domain_slug(domain: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(domain or "").strip().lower()).strip("-")[:80]


def resolve_vmta_name(row: dict[str, Any] | None) -> str:
    """Resolve the exact PowerMTA <virtual-mta> name matching mailflow-jm's conventions."""
    if not row:
        return ""
    vtype = str(row.get("vmta_type") or "").lower()
    if vtype in ("smtp", "oauth2", "oath2", "oauth2-gmail", "relay"):
        return str(row.get("rdns") or row.get("domain") or "").strip()
    cfg = str(row.get("config") or "")
    m = re.search(r"<virtual-mta\s+([^\s>]+)", cfg, re.I)
    if m:
        return m.group(1).strip()
    ip = str(row.get("ip") or "").strip()
    dom = str(row.get("domain") or "").strip()
    if vtype in EXTRA_VMTA_TYPES and ip and dom and "nip.io" not in dom.lower():
        rdns = str(row.get("rdns") or "").strip().lower().rstrip(".")
        dom_l = dom.lower().rstrip(".")
        if rdns == f"mail.{dom_l}" or rdns.endswith("." + dom_l):
            return f"vmta-{ip_to_hostname_token(ip)}"
        return f"vmta-{ip_to_hostname_token(ip)}-{domain_slug(dom)}"
    if ip:
        return f"vmta-{ip_to_hostname_token(ip)}"
    return str(row.get("rdns") or "").strip()


_CERT_LINE_RE = re.compile(r"smtp-client-certificate\s+(\S+)", re.I)
_DIRECT_O365_RE = re.compile(
    r"(?:smtp-hosts|route)\s+(?!lookup-mx:)([^\s#]+\.mail\.protection\.outlook\.com)",
    re.I,
)


def extract_route_ssl_meta(row: dict[str, Any]) -> dict[str, Any]:
    vtype = str(row.get("vmta_type") or "").lower()
    if vtype != "route":
        return {"route_mode": "", "route_ssl": False, "route_cert_domain": "", "route_direct_mx": False}
    cfg = str(row.get("config") or "")
    vname = resolve_vmta_name(row).lower()
    m_cert = _CERT_LINE_RE.search(cfg)
    is_ssl = bool(m_cert) or ("_route_ssl_" in vname)
    cert_dom = ""
    if m_cert:
        cpath = m_cert.group(1).strip()
        base = cpath.rsplit("/", 1)[-1]
        if base.lower().endswith(".pem"):
            stem = base[:-4]
            cert_dom = stem.lower() if stem.lower() not in ("fullchain", "fullchain2", "cert", "privkey") else base
        else:
            cert_dom = base
    return {
        "route_mode": "ssl" if is_ssl else "ip",
        "route_ssl": is_ssl,
        "route_cert_domain": cert_dom if is_ssl else "",
        "route_direct_mx": bool(_DIRECT_O365_RE.search(cfg)),
    }


def infer_route_type(row: dict[str, Any]) -> str:
    vtype = str(row.get("vmta_type") or "default").lower()
    if vtype == "route":
        meta = extract_route_ssl_meta(row)
        return "domain-route-ssl" if meta["route_ssl"] else "domain-route-ip"
    if vtype == "smtp":
        host = str(row.get("smtp_host") or "").lower()
        if "office365" in host or "outlook" in host:
            return "office365-smtp"
        if "gmail" in host or "google" in host:
            return "gmail-smtp"
        return "smtp-relay"
    if vtype in ("oauth2", "oauth2-gmail"):
        return "oauth2-relay"
    if vtype == "default":
        return "default-route"
    return vtype or "direct"


def sanitize_server(row: dict[str, Any], include_secrets: bool = False) -> dict[str, Any]:
    out = dict(row)
    if not include_secrets:
        out.pop("ssh_password_enc", None)
    return out


def sanitize_vmta(row: dict[str, Any], include_secrets: bool = False) -> dict[str, Any]:
    out = dict(row)
    out["vmta_name"] = resolve_vmta_name(row)
    out["route_type"] = infer_route_type(row)
    out.update(extract_route_ssl_meta(row))
    if not include_secrets:
        out.pop("smtp_password_enc", None)
    return out


def list_servers(include_secrets: bool = False, force_refresh: bool = False) -> list[dict[str, Any]]:
    cache_key = ("servers",)
    if not include_secrets and not force_refresh:
        cached = _disc_cache_get(cache_key)
        if cached is not None:
            return cached
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT s.id, s.name, s.host, s.main_ip, s.ips, s.port, s.pmta_http_port,
                       s.pmta_version, s.status, s.ssh_status, s.os, s.country,
                       s.provider_name, s.ssh_user, s.ssh_port, s.ssh_password_enc,
                       s.max_hourly, s.created_at,
                       (SELECT COUNT(*) FROM server_vmtas v WHERE v.server_id = s.id AND v.status = 'active') AS vmta_count,
                       (SELECT COUNT(DISTINCT v.ip) FROM server_vmtas v WHERE v.server_id = s.id AND v.status = 'active' AND v.ip <> '') AS ip_count,
                       (SELECT COUNT(*) FROM server_vmtas v WHERE v.server_id = s.id AND v.status = 'active' AND LOWER(COALESCE(v.vmta_type, 'default')) IN ('default', '', 'ip')) AS default_vmta_count,
                       (SELECT COUNT(*) FROM server_vmtas v WHERE v.server_id = s.id AND v.status = 'active' AND LOWER(COALESCE(v.vmta_type, '')) = 'route') AS route_vmta_count,
                       (SELECT COUNT(*) FROM server_vmtas v WHERE v.server_id = s.id AND v.status = 'active' AND v.vmta_type = 'smtp') AS smtp_vmta_count,
                       (SELECT COUNT(*) FROM pmta_routes r WHERE r.server_id = s.id AND r.status = 'active') AS routes_count
                FROM mta_servers s
                WHERE LOWER(COALESCE(s.status, 'active')) NOT IN ('inactive', 'deleted')
                ORDER BY s.id ASC
                """
            )
            rows = rows_to_list(cur.fetchall())
    out = [sanitize_server(r, include_secrets=include_secrets) for r in rows]
    if not include_secrets:
        _disc_cache_set(cache_key, out, 20.0)
    return out


def get_server(server_id: int, include_secrets: bool = False) -> dict[str, Any] | None:
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, name, host, main_ip, ips, port, pmta_http_port,
                       pmta_version, status, ssh_status, os, country,
                       provider_name, ssh_user, ssh_port, ssh_password_enc,
                       max_hourly, created_at
                FROM mta_servers
                WHERE id = %s
                """,
                (int(server_id),),
            )
            row = cur.fetchone()
    if not row:
        return None
    return sanitize_server(row_to_dict(row), include_secrets=include_secrets)


def get_paused_office_sets() -> tuple[set[int], set[str], set[str], dict[int, str]]:
    """Query Main App's shared PostgreSQL in real time for paused Office accounts, UPNs, and domains.

    Returns (paused_ids, paused_emails, paused_domains, id_to_name).
    """
    try:
        with get_source_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT id, COALESCE(name, '') AS name, LOWER(COALESCE(primary_domain, '')) AS primary_domain
                    FROM office_accounts
                    WHERE COALESCE(is_paused, FALSE) = TRUE
                      AND COALESCE(pause_scope, 'all') <> 'drops_only' 
                    """
                )
                paused_rows = cur.fetchall() or []
                if not paused_rows:
                    return set(), set(), set(), {}
                paused_ids = [int(r["id"]) for r in paused_rows]
                id_to_name = {int(r["id"]): str(r.get("name") or f"#{r['id']}") for r in paused_rows}
                paused_domains: set[str] = {
                    str(r.get("primary_domain") or "").strip().lower()
                    for r in paused_rows
                    if str(r.get("primary_domain") or "").strip()
                }
                paused_emails: set[str] = set()
                cur.execute(
                    """
                    SELECT LOWER(user_principal_name) AS upn
                    FROM office_users
                    WHERE account_id = ANY(%s)
                      AND COALESCE(user_principal_name, '') <> ''
                    """,
                    (paused_ids,),
                )
                for r in cur.fetchall() or []:
                    upn = str(r.get("upn") or "").strip().lower()
                    if upn:
                        paused_emails.add(upn)
                        if "@" in upn:
                            paused_domains.add(upn.split("@", 1)[1].strip().lower())
                cur.execute(
                    """
                    SELECT LOWER(domain) AS domain
                    FROM office_domains
                    WHERE account_id = ANY(%s)
                      AND COALESCE(is_verified, FALSE) = TRUE
                      AND COALESCE(domain, '') <> ''
                    """,
                    (paused_ids,),
                )
                for r in cur.fetchall() or []:
                    dom = str(r.get("domain") or "").strip().lower()
                    if dom:
                        paused_domains.add(dom)
                return set(paused_ids), paused_emails, paused_domains, id_to_name
    except Exception:
        return set(), set(), set(), {}


def is_vmta_row_from_paused_office(
    row: dict[str, Any],
    paused_emails: set[str],
    paused_domains: set[str],
    paused_ids: set[int] | None = None,
) -> bool:
    if paused_ids:
        explicit_aid = int(row.get("office_account_id") or row.get("account_id") or 0)
        if explicit_aid > 0:
            return explicit_aid in paused_ids
    if not paused_emails and not paused_domains:
        return False
    smtp_u = str(row.get("smtp_user") or "").strip().lower()
    if smtp_u:
        if smtp_u in paused_emails:
            return True
        if "@" in smtp_u and smtp_u.split("@", 1)[1].strip().lower() in paused_domains:
            return True
    vtype = str(row.get("vmta_type") or "").strip().lower()
    if vtype != "default":
        raw_dom = str(row.get("domain") or row.get("sending_domain") or "").strip().lower()
        if raw_dom:
            for part in raw_dom.split(","):
                d = part.strip().lower()
                if d and d in paused_domains:
                    return True
    return False


def find_paused_accounts_for_targets(targets: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return any paused Office accounts matching the given target VMTAs/items."""
    if not targets:
        return []
    paused_ids, paused_emails, paused_domains, id_to_name = get_paused_office_sets()
    if not paused_ids:
        return []

    cand_emails: set[str] = set()
    cand_domains: set[str] = set()
    direct_aids: set[int] = set()
    for t in targets:
        if not isinstance(t, dict):
            continue
        aid = int(t.get("office_account_id") or t.get("account_id") or 0)
        if aid > 0:
            if aid in paused_ids:
                direct_aids.add(aid)
            continue
        su = str(t.get("smtp_user") or "").strip().lower()
        if su:
            if su in paused_emails:
                cand_emails.add(su)
            if "@" in su:
                ud = su.split("@", 1)[1].strip().lower()
                if ud in paused_domains:
                    cand_domains.add(ud)
        vtype = str(t.get("vmta_type") or "").strip().lower()
        if vtype != "default":
            raw_dom = str(t.get("sending_domain") or t.get("domain") or "").strip().lower()
            for part in raw_dom.split(","):
                d = part.strip().lower()
                if d and d in paused_domains:
                    cand_domains.add(d)

    if not direct_aids and not cand_emails and not cand_domains:
        return []

    matched = set(direct_aids)
    try:
        with get_source_conn() as conn:
            with conn.cursor() as cur:
                if cand_emails:
                    cur.execute(
                        "SELECT DISTINCT account_id FROM office_users WHERE account_id = ANY(%s) AND LOWER(user_principal_name) = ANY(%s)",
                        (list(paused_ids), list(cand_emails)),
                    )
                    for r in cur.fetchall() or []:
                        matched.add(int(r[0]))
                if cand_domains:
                    cur.execute(
                        "SELECT DISTINCT account_id FROM office_domains WHERE account_id = ANY(%s) AND COALESCE(is_verified, FALSE) = TRUE AND LOWER(domain) = ANY(%s)",
                        (list(paused_ids), list(cand_domains)),
                    )
                    for r in cur.fetchall() or []:
                        matched.add(int(r[0]))
                    cur.execute(
                        "SELECT id FROM office_accounts WHERE id = ANY(%s) AND LOWER(COALESCE(primary_domain, '')) = ANY(%s)",
                        (list(paused_ids), list(cand_domains)),
                    )
                    for r in cur.fetchall() or []:
                        matched.add(int(r[0]))
    except Exception:
        if not matched and (cand_emails or cand_domains):
            matched.update(paused_ids)
    return [{"id": aid, "name": id_to_name.get(aid, f"#{aid}")} for aid in sorted(matched)]


def list_vmtas(
    *,
    server_id: int | None = None,
    server_ids: list[int] | None = None,
    vmta_type: str | None = None,
    vmta_ids: list[int] | None = None,
    ip: str | None = None,
    search: str | None = None,
    active_only: bool = True,
    limit: int = 5000,
    include_secrets: bool = False,
    exclude_paused_office: bool = True,
) -> list[dict[str, Any]]:
    where = []
    params: list[Any] = []
    if active_only:
        where.append("v.status = 'active'")
        where.append("LOWER(COALESCE(s.status, 'active')) NOT IN ('inactive', 'deleted')")
    if server_id:
        where.append("v.server_id = %s")
        params.append(int(server_id))
    if server_ids:
        where.append("v.server_id = ANY(%s)")
        params.append([int(x) for x in server_ids])
    if vmta_type and str(vmta_type).strip().lower() != "all":
        raw_types = [t.strip().lower() for t in str(vmta_type).split(",") if t.strip()]
        expanded_types: list[str] = []
        for rt in raw_types:
            if rt == "pmta":
                expanded_types.extend(["default", "", "ip", "route"])
            elif rt in ("default", "default_route"):
                expanded_types.extend(["default", "", "ip"])
            else:
                expanded_types.append(rt)
        expanded_types = list(dict.fromkeys(expanded_types))
        if expanded_types:
            where.append("LOWER(COALESCE(v.vmta_type, 'default')) = ANY(%s)")
            params.append(expanded_types)
    if vmta_ids:
        where.append("v.id = ANY(%s)")
        params.append([int(x) for x in vmta_ids])
    if ip:
        where.append("v.ip = %s")
        params.append(ip.strip())
    if search:
        like = f"%{search.strip()}%"
        where.append(
            "(v.ip ILIKE %s OR v.rdns ILIKE %s OR v.domain ILIKE %s OR v.smtp_user ILIKE %s OR s.name ILIKE %s)"
        )
        params.extend([like, like, like, like, like])

    clause = ("WHERE " + " AND ".join(where)) if where else ""
    sql = f"""
        SELECT v.id, v.server_id, s.name AS server_name, s.main_ip AS server_ip,
               v.ip, v.rdns, v.domain, v.vmta_type, v.status, v.isp,
               v.smtp_host, v.smtp_port, v.smtp_user, v.smtp_password_enc,
               v.smtp_encryption, v.smtp_auth_type, v.oauth_client_id,
               v.config, v.created_at,
               oa.office_account_id,
               COALESCE(oa.office_account_name, '') AS office_account_name
        FROM server_vmtas v
        JOIN mta_servers s ON s.id = v.server_id
        LEFT JOIN LATERAL (
            SELECT o.id AS office_account_id, o.name AS office_account_name
            FROM office_domains od
            JOIN office_accounts o ON o.id = od.account_id
            WHERE LOWER(od.domain) = LOWER(COALESCE(v.domain, ''))
            ORDER BY COALESCE(od.is_verified, FALSE) DESC, o.id DESC
            LIMIT 1
        ) oa ON TRUE
        {clause}
        ORDER BY CASE LOWER(COALESCE(v.vmta_type, 'default'))
                     WHEN 'default' THEN 1
                     WHEN '' THEN 1
                     WHEN 'ip' THEN 1
                     WHEN 'route' THEN 2
                     ELSE 3
                 END,
                 v.server_id ASC,
                 v.id ASC
        LIMIT %s
    """
    params.append(max(1, min(int(limit), 25000)))
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, params)
            rows = rows_to_list(cur.fetchall())
    if exclude_paused_office and rows:
        paused_ids, paused_emails, paused_domains, _ = get_paused_office_sets()
        if paused_ids:
            rows = [r for r in rows if not is_vmta_row_from_paused_office(r, paused_emails, paused_domains)]
    return [sanitize_vmta(r, include_secrets=include_secrets) for r in rows]


def count_paused_office_routes(server_id: int | None = None) -> dict[str, Any]:
    """Count active route VMTAs currently hidden because their owning Office account is paused."""
    paused_ids, _, paused_domains, id_to_name = get_paused_office_sets()
    if not paused_ids or not paused_domains:
        return {"count": 0, "accounts": []}
    where = ["v.status = 'active'", "LOWER(COALESCE(v.vmta_type, '')) = 'route'"]
    params: list[Any] = []
    if server_id:
        where.append("v.server_id = %s")
        params.append(int(server_id))
    where.append("LOWER(COALESCE(v.domain, '')) = ANY(%s)")
    params.append(list(paused_domains))
    try:
        with get_source_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    f"""
                    SELECT COUNT(*),
                           ARRAY_REMOVE(ARRAY_AGG(DISTINCT o.name), NULL)
                    FROM server_vmtas v
                    LEFT JOIN office_domains od ON LOWER(od.domain) = LOWER(COALESCE(v.domain, ''))
                    LEFT JOIN office_accounts o ON o.id = od.account_id AND COALESCE(o.is_paused, FALSE) = TRUE AND COALESCE(o.pause_scope, 'all') <> 'drops_only'
                    WHERE {' AND '.join(where)}
                    """,
                    params,
                )
                row = cur.fetchone()
                cnt = int(row[0] or 0) if row else 0
                accts = sorted({str(x) for x in (row[1] or []) if str(x or "").strip()}) if row else []
                if cnt > 0 and not accts:
                    accts = sorted(id_to_name.values())
                return {"count": cnt, "accounts": accts}
    except Exception:
        return {"count": 0, "accounts": []}


def list_routes(
    server_id: int | None = None,
    *,
    active_only: bool = True,
    exclude_paused_office: bool = True,
) -> list[dict[str, Any]]:
    clauses = []
    plist: list[Any] = []
    if active_only:
        clauses.append("COALESCE(r.status, 'active') = 'active'")
    if server_id:
        clauses.append("r.server_id = %s")
        plist.append(int(server_id))
    clauses.append("(s.id IS NULL OR LOWER(COALESCE(s.status, 'active')) NOT IN ('inactive', 'deleted'))")
    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    params = tuple(plist)
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT r.id, r.server_id, s.name AS server_name, s.main_ip AS server_ip,
                       r.domain, r.route_config, r.status, r.created_at,
                       oa.office_account_id,
                       COALESCE(oa.office_account_name, '') AS office_account_name
                FROM pmta_routes r
                LEFT JOIN mta_servers s ON s.id = r.server_id
                LEFT JOIN LATERAL (
                    SELECT o.id AS office_account_id, o.name AS office_account_name
                    FROM office_domains od
                    JOIN office_accounts o ON o.id = od.account_id
                    WHERE LOWER(od.domain) = LOWER(COALESCE(r.domain, ''))
                    ORDER BY COALESCE(od.is_verified, FALSE) DESC, o.id DESC
                    LIMIT 1
                ) oa ON TRUE
                {where}
                ORDER BY r.server_id ASC, r.domain ASC
                """,
                params,
            )
            rows = rows_to_list(cur.fetchall())
    for r in rows:
        m = re.search(r"<virtual-mta\s+([^\s>]+)", str(r.get("route_config") or ""), re.I)
        r["vmta_name"] = m.group(1).strip() if m else ""
        ipm = re.search(r"smtp-source-ip\s+([^\s]+)", str(r.get("route_config") or ""), re.I)
        r["sending_ip"] = ipm.group(1).strip() if ipm else str(r.get("server_ip") or "")
    if exclude_paused_office and rows:
        paused_ids, _, paused_domains, _ = get_paused_office_sets()
        if paused_ids and paused_domains:
            rows = [r for r in rows if str(r.get("domain") or "").strip().lower() not in paused_domains]
    return rows


def list_smtp_servers(include_secrets: bool = False) -> list[dict[str, Any]]:
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, name, host, port, username, password_enc, provider,
                       status, max_hourly, main_ip, notes, created_at
                FROM smtp_servers
                ORDER BY id ASC
                """
            )
            rows = rows_to_list(cur.fetchall())
    if not include_secrets:
        for r in rows:
            r.pop("password_enc", None)
    return rows


def list_predefined_headers(force_refresh: bool = False) -> list[dict[str, Any]]:
    cache_key = ("predefined_headers",)
    if not force_refresh:
        cached = _disc_cache_get(cache_key)
        if cached is not None:
            return cached
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT id, name, content, created_at FROM predefined_headers ORDER BY id ASC")
            rows = rows_to_list(cur.fetchall())
    _disc_cache_set(cache_key, rows, 30.0)
    return rows


def list_office_accounts(include_secrets: bool = False, force_refresh: bool = False) -> list[dict[str, Any]]:
    cache_key = ("office_accounts",)
    if not include_secrets and not force_refresh:
        cached = _disc_cache_get(cache_key)
        if cached is not None:
            # Always overlay real-time is_paused / paused_at from PostgreSQL so pause toggles take effect immediately across all workers
            try:
                with get_source_conn() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            SELECT id,
                                   (COALESCE(is_paused, FALSE) AND COALESCE(pause_scope, 'all') <> 'drops_only'),
                                   paused_at,
                                   (COALESCE(is_paused, FALSE) AND COALESCE(pause_scope, 'all') = 'drops_only'),
                                   auto_resume_at
                            FROM office_accounts
                            """
                        )
                        live_map = {int(r[0]): (bool(r[1]), r[2], bool(r[3]), r[4]) for r in (cur.fetchall() or [])}
                for r in cached:
                    aid = int(r.get("id") or 0)
                    if aid in live_map:
                        r["is_paused"] = live_map[aid][0]
                        r["paused_at"] = live_map[aid][1].isoformat() if hasattr(live_map[aid][1], "isoformat") else live_map[aid][1]
                        r["drops_paused"] = live_map[aid][2]
                        r["auto_resume_at"] = live_map[aid][3].isoformat() if hasattr(live_map[aid][3], "isoformat") else live_map[aid][3]
            except Exception:
                pass
            return cached
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT a.id, a.name, a.tenant_id, a.client_id, a.client_secret_enc,
                       a.primary_domain, a.org_name, a.status, a.last_error,
                       a.last_checked_at, a.users_count, a.domains_count,
                       a.licenses_total, a.licenses_used, a.licenses_json,
                       a.notes, a.created_at,
                       (COALESCE(a.is_paused, FALSE) AND COALESCE(a.pause_scope, 'all') <> 'drops_only') AS is_paused,
                       (COALESCE(a.is_paused, FALSE) AND COALESCE(a.pause_scope, 'all') = 'drops_only') AS drops_paused,
                       a.paused_at,
                       a.auto_resume_at,
                       COALESCE(a.account_label, '') AS account_label,
                       (SELECT COUNT(*) FROM office_domains d WHERE d.account_id = a.id) AS db_domains_count,
                       (SELECT COUNT(*) FROM office_domains d WHERE d.account_id = a.id AND d.is_verified = TRUE) AS verified_domains_count,
                       (SELECT COUNT(*) FROM office_users u WHERE u.account_id = a.id) AS db_users_count,
                       (SELECT COUNT(*) FROM office_users u WHERE u.account_id = a.id AND COALESCE(u.password_enc, '') <> '') AS smtp_ready_users_count
                FROM office_accounts a
                ORDER BY a.id ASC
                """
            )
            rows = rows_to_list(cur.fetchall())
    if not include_secrets:
        for r in rows:
            r.pop("client_secret_enc", None)
        _disc_cache_set(cache_key, rows, 10.0)
    return rows


def get_office_account(account_id: int, include_secrets: bool = False) -> dict[str, Any] | None:
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, name, tenant_id, client_id, client_secret_enc,
                       primary_domain, org_name, status, last_error,
                       last_checked_at, users_count, domains_count,
                       licenses_total, licenses_used, licenses_json,
                       notes, created_at,
                       (COALESCE(is_paused, FALSE) AND COALESCE(pause_scope, 'all') <> 'drops_only') AS is_paused,
                       (COALESCE(is_paused, FALSE) AND COALESCE(pause_scope, 'all') = 'drops_only') AS drops_paused,
                       paused_at,
                       auto_resume_at,
                       COALESCE(account_label, '') AS account_label
                FROM office_accounts
                WHERE id = %s
                """,
                (int(account_id),),
            )
            row = cur.fetchone()
    if not row:
        return None
    out = row_to_dict(row)
    if not include_secrets:
        out.pop("client_secret_enc", None)
    return out


def is_office_account_paused(account_id: int) -> tuple[bool, str]:
    """Check Main App's shared office_accounts.is_paused flag in real time."""
    aid = int(account_id or 0)
    if aid <= 0:
        return False, ""
    try:
        with get_source_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT name, (COALESCE(is_paused, FALSE) AND COALESCE(pause_scope, 'all') <> 'drops_only') FROM office_accounts WHERE id = %s",
                    (aid,),
                )
                row = cur.fetchone()
        if row and bool(row[1]):
            return True, str(row[0] or f"#{aid}")
    except Exception:
        return False, ""
    return False, ""


def assert_office_account_not_paused(account_id: int, action: str = "perform this action") -> None:
    paused, name = is_office_account_paused(account_id)
    if paused:
        raise ValueError(
            f"Office account '{name}' (#{int(account_id)}) is PAUSED in Main App. "
            f"Resume it on Office Accounts before you {action}."
        )


def _dedup_office_domain_rows(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate mixed-case duplicate office_domains rows by (account_id, lower(domain))."""
    by_key: dict[tuple[int, str], dict[str, Any]] = {}
    order: list[tuple[int, str]] = []
    for r in rows or []:
        dom_raw = str(r.get("domain") or "").strip()
        if not dom_raw:
            continue
        dom_low = dom_raw.lower()
        key = (int(r.get("account_id") or 0), dom_low)
        row_norm = dict(r)
        row_norm["domain"] = dom_low
        if key not in by_key:
            by_key[key] = row_norm
            order.append(key)
        else:
            prev = by_key[key]
            # Prefer verified, default, or newer row
            prev_score = (1 if prev.get("is_verified") else 0, 1 if prev.get("is_default") else 0, int(prev.get("id") or 0))
            cur_score = (1 if row_norm.get("is_verified") else 0, 1 if row_norm.get("is_default") else 0, int(row_norm.get("id") or 0))
            if cur_score > prev_score:
                by_key[key] = row_norm
    return [by_key[k] for k in order]


def list_office_domains(account_id: int, verified_only: bool = False) -> list[dict[str, Any]]:
    extra = "AND is_verified = TRUE" if verified_only else ""
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT id, account_id, domain, dns_provider, is_verified, is_default,
                       last_error, verified_at, created_at
                FROM office_domains
                WHERE account_id = %s {extra}
                ORDER BY is_default DESC, LOWER(domain) ASC, id DESC
                """,
                (int(account_id),),
            )
            return _dedup_office_domain_rows(rows_to_list(cur.fetchall()))


def list_all_office_domains(
    *,
    account_ids: list[int] | None = None,
    verified_only: bool = True,
    force_refresh: bool = False,
    exclude_paused: bool = True,
) -> list[dict[str, Any]]:
    """Single-query fetch of Office domains across multiple (or all) accounts with account_name."""
    ids_tuple = tuple(sorted({int(x) for x in (account_ids or []) if int(x) > 0}))
    cache_key = ("office_domains_all", ids_tuple, bool(verified_only), bool(exclude_paused))
    if not force_refresh:
        cached = _disc_cache_get(cache_key)
        if cached is not None:
            if exclude_paused and cached:
                paused_ids, _, _, _ = get_paused_office_sets()
                if paused_ids:
                    cached = [r for r in cached if int(r.get("account_id") or 0) not in paused_ids]
            return cached
    where = []
    params: list[Any] = []
    if ids_tuple:
        where.append("d.account_id = ANY(%s)")
        params.append(list(ids_tuple))
    if verified_only:
        where.append("d.is_verified = TRUE")
    if exclude_paused:
        where.append("NOT (COALESCE(a.is_paused, FALSE) = TRUE AND COALESCE(a.pause_scope, 'all') <> 'drops_only')")
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT d.id, d.account_id,
                       COALESCE(NULLIF(a.name, ''), 'Account #' || d.account_id::text) AS account_name,
                       d.domain, d.dns_provider, d.is_verified, d.is_default,
                       d.last_error, d.verified_at, d.created_at
                FROM office_domains d
                JOIN office_accounts a ON a.id = d.account_id
                {clause}
                ORDER BY d.account_id ASC, d.is_default DESC, LOWER(d.domain) ASC, d.id DESC
                """,
                params,
            )
            rows = _dedup_office_domain_rows(rows_to_list(cur.fetchall()))
    _disc_cache_set(cache_key, rows, 20.0)
    return rows


def list_office_users(
    account_id: int,
    *,
    domain: str | None = None,
    with_password_only: bool = False,
    limit: int = 2000,
    include_secrets: bool = False,
) -> list[dict[str, Any]]:
    where = ["account_id = %s"]
    params: list[Any] = [int(account_id)]
    if domain:
        where.append("LOWER(domain) = LOWER(%s)")
        params.append(domain.strip())
    if with_password_only:
        where.append("COALESCE(password_enc, '') <> ''")
    params.append(max(1, min(int(limit), 5000)))
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT id, account_id, graph_user_id, user_principal_name, display_name,
                       domain, sku_id, sku_name, password_enc, status, last_error,
                       usage_location, created_at
                FROM office_users
                WHERE {' AND '.join(where)}
                ORDER BY id DESC
                LIMIT %s
                """,
                params,
            )
            rows = rows_to_list(cur.fetchall())
    if not include_secrets:
        for r in rows:
            r.pop("password_enc", None)
    return rows


def get_infrastructure_summary(force_refresh: bool = False) -> dict[str, Any]:
    cache_key = ("infra_summary",)
    if not force_refresh:
        cached = _disc_cache_get(cache_key)
        if cached is not None:
            return cached
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT
                    (SELECT COUNT(*) FROM mta_servers WHERE status = 'active') AS total_servers,
                    (SELECT COUNT(*) FROM server_vmtas WHERE status = 'active') AS total_vmtas,
                    (SELECT COUNT(DISTINCT ip) FROM server_vmtas WHERE status = 'active' AND ip <> '') AS total_ips,
                    (SELECT COUNT(*) FROM server_vmtas WHERE status = 'active' AND vmta_type = 'default') AS default_vmtas,
                    (SELECT COUNT(*) FROM server_vmtas WHERE status = 'active' AND vmta_type = 'route') AS route_vmtas,
                    (SELECT COUNT(*) FROM server_vmtas WHERE status = 'active' AND vmta_type = 'smtp') AS smtp_vmtas,
                    (SELECT COUNT(*) FROM pmta_routes WHERE status = 'active') AS total_routes,
                    (SELECT COUNT(*) FROM office_accounts) AS total_office_accounts,
                    (SELECT COUNT(*) FROM office_domains WHERE is_verified = TRUE) AS verified_office_domains,
                    (SELECT COUNT(*) FROM office_users) AS total_office_users
                """
            )
            row = row_to_dict(cur.fetchone())
    _disc_cache_set(cache_key, row, 20.0)
    return row


def list_affiliate_networks(force_refresh: bool = False) -> list[dict[str, Any]]:
    """Read live active Affiliate Networks directly from mailflow_jm (excluding deleted)."""
    cache_key = ("affiliate_networks",)
    if not force_refresh:
        cached = _disc_cache_get(cache_key)
        if cached is not None:
            return cached
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT n.id, n.name, COALESCE(n.platform::text, '') AS platform,
                       COALESCE(n.status::text, 'active') AS status,
                       (
                           SELECT COUNT(*) FROM offers o
                           WHERE o.network_id = n.id
                             AND LOWER(COALESCE(o.status::text, 'active')) != 'deleted'
                       ) AS offer_count
                FROM affiliate_networks n
                WHERE LOWER(COALESCE(n.status::text, 'active')) != 'deleted'
                ORDER BY n.name ASC, n.id ASC
                """
            )
            rows = rows_to_list(cur.fetchall())
    _disc_cache_set(cache_key, rows, 30.0)
    return rows


def list_offers(
    *,
    network_id: int | None = None,
    search: str | None = None,
    limit: int = 5000,
    force_refresh: bool = False,
) -> list[dict[str, Any]]:
    """Read live active Offers directly from mailflow_jm (optionally filtered by network_id / search)."""
    lim = max(1, min(int(limit or 5000), 10000))
    use_cache = not (search and search.strip())
    cache_key = ("offers", int(network_id or 0), lim)
    if use_cache and not force_refresh:
        cached = _disc_cache_get(cache_key)
        if cached is not None:
            return cached
    where = [
        "LOWER(COALESCE(o.status::text, 'active')) != 'deleted'",
        "(n.id IS NULL OR LOWER(COALESCE(n.status::text, 'active')) != 'deleted')",
    ]
    params: list[Any] = []
    if network_id:
        where.append("o.network_id = %s")
        params.append(int(network_id))
    if search and search.strip():
        raw_q = search.strip()
        clean_id_q = raw_q.lstrip("#").strip()
        like = f"%{raw_q}%"
        like_id = f"%{clean_id_q}%" if clean_id_q else like
        where.append(
            "(o.name ILIKE %s OR COALESCE(o.external_offer_id::text, '') ILIKE %s OR o.id::text ILIKE %s)"
        )
        params.extend([like, like_id, like_id])
    params.append(lim)
    with get_source_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT o.id, o.network_id,
                       COALESCE(o.external_offer_id::text, '') AS external_offer_id,
                       o.name,
                       COALESCE(o.payout::text, '') AS payout,
                       COALESCE(o.vertical::text, '') AS vertical,
                       COALESCE(o.status::text, 'active') AS status,
                       COALESCE(o.tracking_url::text, '') AS tracking_url,
                       COALESCE(n.name, '') AS network_name
                FROM offers o
                LEFT JOIN affiliate_networks n ON n.id = o.network_id
                WHERE {' AND '.join(where)}
                ORDER BY CASE WHEN LOWER(COALESCE(o.status::text, 'active')) = 'active' THEN 0 ELSE 1 END, o.id DESC
                LIMIT %s
                """,
                params,
            )
            rows = rows_to_list(cur.fetchall())
    if use_cache:
        _disc_cache_set(cache_key, rows, 30.0)
    return rows


def list_storage_accounts(provider: str | None = None, force_refresh: bool = False) -> list[dict[str, Any]]:
    """Read active storage accounts (e.g. Cloudflare R2, S3, GCS) from mailflow_jm."""
    prov_norm = (provider or "").strip().lower()
    cache_key = ("storage_accounts", prov_norm)
    if not force_refresh:
        cached = _disc_cache_get(cache_key)
        if cached is not None:
            return cached
    where = ["LOWER(COALESCE(status::text, 'active')) != 'deleted'"]
    params: list[Any] = []
    if prov_norm:
        where.append("LOWER(provider::text) = %s")
        params.append(prov_norm)
    try:
        with get_source_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    f"""
                    SELECT id, LOWER(COALESCE(provider::text, '')) AS provider,
                           COALESCE(name::text, '') AS name,
                           COALESCE(bucket::text, '') AS bucket,
                           COALESCE(region::text, '') AS region,
                           COALESCE(public_base::text, '') AS public_base,
                           COALESCE(status::text, 'active') AS status
                    FROM storage_accounts
                    WHERE {' AND '.join(where)}
                    ORDER BY id DESC
                    """,
                    params,
                )
                rows = rows_to_list(cur.fetchall())
        _disc_cache_set(cache_key, rows, 30.0)
        return rows
    except Exception:
        return []


def _s3_list_html_objects(
    *,
    provider: str,
    bucket: str,
    region: str,
    public_base: str,
    access_key: str,
    secret: str,
    extra: dict[str, Any],
) -> list[dict[str, Any]]:
    """Minimal SigV4 S3/R2 ListObjectsV2 matching mailflow-jm's storage_providers.list_s3_html."""
    import hashlib
    import hmac
    import xml.etree.ElementTree as ET
    from datetime import datetime, timezone
    from urllib.parse import quote
    import requests

    endpoint = str(extra.get("endpoint") or "").strip()
    endpoint = re.sub(r"^https?://", "", endpoint).strip().strip("/")
    reg = str(region or "").strip() or "us-east-1"
    if endpoint:
        host = endpoint
        sign_region = "auto" if provider == "r2" else reg
    elif provider == "r2":
        cf = str(extra.get("cf_account") or "").strip()
        if not cf:
            return []
        host = f"{cf}.r2.cloudflarestorage.com"
        sign_region = "auto"
    elif provider == "digitalocean":
        do_reg = str(region or "").strip() or "nyc3"
        host = f"{do_reg}.digitaloceanspaces.com"
        sign_region = do_reg
    else:
        host = f"s3.{reg}.amazonaws.com"
        sign_region = reg

    path = "/" + quote(bucket, safe="")
    query_params = {"list-type": "2", "max-keys": "500"}
    canon_query = "&".join(
        f"{quote(k, safe='-_.~')}={quote(str(query_params[k]), safe='-_.~')}"
        for k in sorted(query_params)
    )
    payload_hash = hashlib.sha256(b"").hexdigest()
    amz_date = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    date_stamp = amz_date[:8]
    hdrs = {"host": host, "x-amz-content-sha256": payload_hash, "x-amz-date": amz_date}
    names = sorted(hdrs)
    canon_hdrs = "".join(f"{n}:{hdrs[n]}\n" for n in names)
    signed_hdrs = ";".join(names)
    canonical = f"GET\n{path}\n{canon_query}\n{canon_hdrs}\n{signed_hdrs}\n{payload_hash}"
    scope = f"{date_stamp}/{sign_region}/s3/aws4_request"
    to_sign = (
        "AWS4-HMAC-SHA256\n"
        + amz_date
        + "\n"
        + scope
        + "\n"
        + hashlib.sha256(canonical.encode()).hexdigest()
    )
    k = ("AWS4" + secret).encode()
    for part in (date_stamp, sign_region, "s3", "aws4_request"):
        k = hmac.new(k, part.encode(), hashlib.sha256).digest()
    sig = hmac.new(k, to_sign.encode(), hashlib.sha256).hexdigest()
    auth = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, "
        f"SignedHeaders={signed_hdrs}, Signature={sig}"
    )
    res = requests.get(
        f"https://{host}{path}?{canon_query}",
        headers={
            "Host": host,
            "x-amz-content-sha256": payload_hash,
            "x-amz-date": amz_date,
            "Authorization": auth,
        },
        timeout=15,
    )
    if res.status_code >= 400:
        return []

    base = str(public_base or "").strip().rstrip("/")
    if not base:
        if provider == "s3":
            base = f"https://{bucket}.s3.{reg}.amazonaws.com"
        elif provider == "digitalocean":
            base = f"https://{bucket}.{reg or 'nyc3'}.digitaloceanspaces.com"
    root = ET.fromstring(res.text or "<ListBucketResult></ListBucketResult>")
    out: list[dict[str, Any]] = []
    for el in root.iter():
        if el.tag.rsplit("}", 1)[-1] != "Key" or not el.text:
            continue
        full = el.text.strip()
        if not full.lower().endswith(".html"):
            continue
        name = full.rsplit("/", 1)[-1]
        url = f"{base}/{quote(full.lstrip('/'), safe='/')}" if base else ""
        out.append({
            "bucket": bucket,
            "name": name,
            "path": full,
            "url": url,
            "mode": "router" if name == "r.html" else "domain",
        })
    return out


def list_storage_html_choices(provider: str) -> list[dict[str, Any]]:
    """List live HTML redirect files for a configured storage provider (matching mailflow-jm /jm/storage/html)."""
    import json
    from app.security import decrypt_source_secret

    prov = str(provider or "").strip().lower()
    if not prov:
        return []
    rows_out: list[dict[str, Any]] = []
    try:
        with get_source_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT id, LOWER(COALESCE(provider::text, '')) AS provider,
                           COALESCE(name::text, '') AS name,
                           COALESCE(bucket::text, '') AS bucket,
                           COALESCE(region::text, '') AS region,
                           COALESCE(public_base::text, '') AS public_base,
                           COALESCE(access_key_enc::text, '') AS access_key_enc,
                           COALESCE(secret_enc::text, '') AS secret_enc,
                           COALESCE(extra_enc::text, '') AS extra_enc
                    FROM storage_accounts
                    WHERE LOWER(COALESCE(provider::text, '')) = %s
                      AND LOWER(COALESCE(status::text, 'active')) != 'deleted'
                    ORDER BY id DESC
                    """,
                    (prov,),
                )
                accounts = rows_to_list(cur.fetchall())
    except Exception:
        return []

    for acc in accounts:
        ak = decrypt_source_secret(acc.get("access_key_enc") or "")
        sk = decrypt_source_secret(acc.get("secret_enc") or "")
        extra_raw = decrypt_source_secret(acc.get("extra_enc") or "")
        try:
            extra = json.loads(extra_raw) if extra_raw else {}
            if not isinstance(extra, dict):
                extra = {}
        except Exception:
            extra = {}
        buckets = []
        primary_b = str(acc.get("bucket") or "").strip()
        if primary_b:
            buckets.append(primary_b)
        for b in (extra.get("buckets") or []):
            bs = str(b or "").strip()
            if bs and bs not in buckets:
                buckets.append(bs)
        if prov in ("r2", "s3", "digitalocean") and ak and sk:
            for b in buckets:
                try:
                    found = _s3_list_html_objects(
                        provider=prov,
                        bucket=b,
                        region=str(acc.get("region") or ""),
                        public_base=str(acc.get("public_base") or ""),
                        access_key=ak,
                        secret=sk,
                        extra=extra,
                    )
                    for item in found:
                        rows_out.append({
                            "account_id": int(acc["id"]),
                            "account_name": str(acc.get("name") or ""),
                            **item,
                        })
                except Exception:
                    continue
    return rows_out


def get_office_outbound_radar() -> list[dict[str, Any]]:
    """Read live outbound SmartHost routing status per Office account from Main App DB."""
    try:
        with get_source_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT id, name, primary_domain,
                           (COALESCE(is_paused, FALSE) AND COALESCE(pause_scope, 'all') <> 'drops_only') AS is_paused,
                           (COALESCE(is_paused, FALSE) AND COALESCE(pause_scope, 'all') = 'drops_only') AS drops_paused,
                           COALESCE(live_outbound_mode, '') AS live_outbound_mode,
                           COALESCE(live_outbound_smarthosts, '[]'::jsonb) AS live_outbound_smarthosts,
                           live_outbound_checked_at
                    FROM office_accounts
                    ORDER BY id ASC
                    """
                )
                rows = rows_to_list(cur.fetchall())
        out: list[dict[str, Any]] = []
        for r in rows:
            shs = r.get("live_outbound_smarthosts") if isinstance(r.get("live_outbound_smarthosts"), list) else []
            out.append({
                "account_id": int(r["id"]),
                "account_name": str(r.get("name") or f"#{r['id']}"),
                "primary_domain": str(r.get("primary_domain") or ""),
                "is_paused": bool(r.get("is_paused")),
                "live_outbound_mode": str(r.get("live_outbound_mode") or ""),
                "live_outbound_smarthosts": shs,
                "live_outbound_checked_at": (r["live_outbound_checked_at"].isoformat() if hasattr(r.get("live_outbound_checked_at"), "isoformat") else (str(r.get("live_outbound_checked_at")) if r.get("live_outbound_checked_at") else None)),
            })
        return out
    except Exception:
        return []
