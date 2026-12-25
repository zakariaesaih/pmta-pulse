"""Office 365 Graph client, per-domain test user provisioning, isolated PMTA SMTP testing, warmup & health checks."""

from __future__ import annotations

import base64
import json
import logging
import random
import re
import secrets
import string
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timezone
from typing import Any

import psycopg2.extras
import requests
from requests.adapters import HTTPAdapter

from app.config import OFFICE_TEST_VMTA_PREFIX
from app.db import get_app_conn, row_to_dict, rows_to_list
from app.discovery import (
    get_office_account,
    get_server,
    list_office_accounts,
    list_office_domains,
    list_servers,
    list_vmtas,
)
from app.pmta_client import (
    cleanup_office_test_vmtas_on_server,
    deploy_office_graph_vmtas_to_server,
    deploy_office_test_vmtas_to_server,
    fetch_pmta_accounting_events,
    fetch_pmta_queue_errors,
    inject_test_email,
    parse_dsn_diagnostics,
)
from app.security import decrypt_app_secret, decrypt_source_secret, encrypt_app_secret
from app.test_engine import (
    build_test_message,
    create_test_run,
    infer_provider_from_email,
)

log = logging.getLogger(__name__)

OFFICE_GRAPH_PUBLIC_CLIENT_ID = "d3590ed6-52b3-4102-aeff-aad2292ab01c"
OFFICE_GRAPH_SCOPE = "https://graph.microsoft.com/Mail.Send offline_access"
_GRAPH_USER_TOKEN_CACHE: dict[tuple[str, str], tuple[float, str]] = {}
_GRAPH_USER_TOKEN_LOCK = threading.Lock()
_GRAPH_APP_TOKEN_CACHE: dict[int, tuple[float, str]] = {}
_GRAPH_APP_TOKEN_LOCK = threading.Lock()

_FIRST_NAMES = [
    "amanda", "andrew", "anthony", "ashley", "benjamin", "brandon", "brittany", "cameron",
    "charles", "chloe", "christopher", "daniel", "david", "emily", "emma", "ethan",
    "grace", "hannah", "jacob", "james", "jennifer", "jessica", "john", "jonathan",
    "joseph", "joshua", "justin", "katherine", "kevin", "lauren", "liam", "logan",
    "lucas", "madison", "mason", "matthew", "megan", "michael", "nathan", "nicholas",
    "noah", "olivia", "rachel", "rebecca", "robert", "ryan", "samantha", "samuel",
    "sarah", "sophia", "stephanie", "thomas", "tyler", "victoria", "william", "zachary",
]
_LAST_NAMES = [
    "adams", "allen", "anderson", "baker", "brown", "campbell", "carter", "clark",
    "collins", "cooper", "davis", "edwards", "evans", "garcia", "gonzalez", "green",
    "hall", "harris", "hernandez", "hill", "jackson", "johnson", "jones", "king",
    "lee", "lewis", "lopez", "martin", "martinez", "miller", "mitchell", "moore",
    "morris", "murphy", "nelson", "parker", "perez", "phillips", "ramirez", "reed",
    "roberts", "robinson", "rodriguez", "rogers", "sanchez", "scott", "smith", "stewart",
    "taylor", "thomas", "thompson", "torres", "turner", "walker", "ward", "white",
    "williams", "wilson", "wright", "young",
]


def _parse_custom_display_names(raw: Any) -> list[str]:
    """Parse optional custom Display Name(s): single string, multi-line text, or list."""
    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        parts = [str(x or "") for x in raw]
    else:
        parts = str(raw or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out: list[str] = []
    for part in parts:
        cleaned = re.sub(r"[\x00-\x1f\x7f]+", " ", part).strip()[:255]
        if cleaned:
            out.append(cleaned)
    return out


def _apply_custom_display_names(planned: list[dict[str, Any]], custom_names: list[str]) -> None:
    """Override each planned user's Microsoft 365 displayName (round-robin if multiple lines given)."""
    if not custom_names or not planned:
        return
    n = len(custom_names)
    for idx, spec in enumerate(planned):
        spec["display_name"] = custom_names[idx % n]


def _plan_clean_office_users(
    target_domains: list[str],
    n_per_dom: int,
    existing_upns: set[str] | None = None,
    display_name: Any = "",
) -> list[dict[str, Any]]:
    """Plan realistic mailflow-jm-style first.last@domain accounts without random digit suffixes."""
    used = {str(x or "").strip().lower() for x in (existing_upns or set()) if x}
    planned: list[dict[str, Any]] = []
    for dom in target_domains:
        for _ in range(n_per_dom):
            fn = ""
            ln = ""
            local = ""
            upn = ""
            for _attempt in range(30):
                fn = random.choice(_FIRST_NAMES)
                ln = random.choice(_LAST_NAMES)
                local = f"{fn}.{ln}"
                upn = f"{local}@{dom}".lower()
                if upn not in used:
                    break
            else:
                suffix = "".join(random.choices(string.digits, k=2))
                local = f"{fn}.{ln}{suffix}"
                upn = f"{local}@{dom}".lower()
            used.add(upn)
            planned.append({
                "domain": dom,
                "first_name": fn.title(),
                "last_name": ln.title(),
                "local": local,
                "upn": upn,
                "display_name": f"{fn.title()} {ln.title()}",
                "password": _generate_strong_password(14),
            })
    _apply_custom_display_names(planned, _parse_custom_display_names(display_name))
    return planned

_EXCHANGE_SKU_HINTS = (
    "EXCHANGE", "O365", "ENTERPRISE", "SPE_E", "SPB", "STANDARDPACK",
    "DEVELOPERPACK", "STANDARDWOFFPACK", "M365", "BUSINESS",
)


class GraphError(RuntimeError):
    pass


_GRAPH_SESSION = requests.Session()
_GRAPH_ADAPTER = HTTPAdapter(pool_connections=48, pool_maxsize=48)
_GRAPH_SESSION.mount("https://", _GRAPH_ADAPTER)
_TOKEN_CACHE_LOCK = threading.Lock()
_TOKEN_CACHE: dict[tuple[str, str], tuple[float, str]] = {}
_SKU_CACHE_LOCK = threading.Lock()
_SKU_CACHE: dict[tuple[str, str], tuple[float, str, str]] = {}


def _get_graph_token(tenant_id: str, client_id: str, client_secret: str) -> str:
    ck = (tenant_id, client_id)
    now = time.time()
    with _TOKEN_CACHE_LOCK:
        hit = _TOKEN_CACHE.get(ck)
        if hit and hit[0] > now + 60:
            return hit[1]

    url = f"https://login.microsoftonline.com/{urllib.parse.quote(tenant_id)}/oauth2/v2.0/token"
    try:
        resp = _GRAPH_SESSION.post(
            url,
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "scope": "https://graph.microsoft.com/.default",
                "grant_type": "client_credentials",
            },
            timeout=25,
        )
        if resp.status_code >= 400:
            raise GraphError(f"Token HTTP {resp.status_code}: {resp.text[:260]}")
        data = resp.json()
        token = data.get("access_token")
        if not token:
            raise GraphError("No access_token returned by Microsoft identity platform")
        expires_in = int(data.get("expires_in") or 3000)
        with _TOKEN_CACHE_LOCK:
            _TOKEN_CACHE[ck] = (now + min(expires_in - 120, 2700), token)
        return token
    except GraphError:
        raise
    except Exception as exc:
        raise GraphError(f"Token request failed: {str(exc)[:240]}") from exc


def _graph_req(
    token: str,
    path: str,
    *,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
    timeout: int = 30,
) -> dict[str, Any]:
    url = path if path.startswith("https://") else f"https://graph.microsoft.com/v1.0{path}"
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
    }
    if payload is not None:
        headers["Content-Type"] = "application/json"

    last_err: Exception | None = None
    for attempt in range(5):
        try:
            resp = _GRAPH_SESSION.request(
                method,
                url,
                headers=headers,
                json=payload if payload is not None else None,
                timeout=timeout,
            )
            if resp.status_code in (429, 500, 502, 503, 504) and attempt < 4:
                retry_after = float(resp.headers.get("Retry-After") or (2.0 * (attempt + 1)))
                time.sleep(min(max(retry_after, 1.0), 25.0))
                continue
            if resp.status_code >= 400:
                raw = resp.text or ""
                try:
                    err_msg = resp.json().get("error", {}).get("message") or raw
                except Exception:
                    err_msg = raw
                raise GraphError(f"Graph HTTP {resp.status_code}: {str(err_msg)[:280]}")
            if not resp.content:
                return {}
            return resp.json()
        except GraphError:
            raise
        except Exception as exc:
            last_err = exc
            if attempt < 4:
                time.sleep(1.0 * (attempt + 1))
                continue
            raise GraphError(f"Graph error: {str(exc)[:240]}") from exc
    raise GraphError(f"Graph error: {last_err}")


def _is_upn_collision_error(err_text: str) -> bool:
    low = str(err_text or "").lower()
    return (
        "already exists" in low
        or "objectconflict" in low
        or ("userprincipalname" in low and ("duplicate" in low or "conflict" in low or "unique" in low))
        or ("mailnickname" in low and ("duplicate" in low or "already" in low))
        or ("proxyaddresses" in low and "already" in low)
    )


def _create_graph_user_with_retry(
    token: str,
    spec: dict[str, Any],
    *,
    chosen_sku: str = "",
    chosen_sku_name: str = "",
    include_name_parts: bool = True,
    max_attempts: int = 8,
) -> dict[str, Any]:
    """Create one Entra ID user with automatic UPN-collision regeneration & 429 retry."""
    dom = str(spec.get("domain") or "").strip().lower()
    fn_cur = str(spec.get("first_name") or "").strip()
    ln_cur = str(spec.get("last_name") or "").strip()
    custom_disp = str(spec.get("display_name") or "").strip()
    keep_custom_disp = bool(custom_disp and custom_disp.lower() != f"{fn_cur} {ln_cur}".strip().lower())
    local_cur = str(spec.get("local") or "").strip().lower()
    upn_cur = str(spec.get("upn") or f"{local_cur}@{dom}").strip().lower()
    pwd = str(spec.get("password") or _generate_strong_password(14))

    last_err = ""
    for attempt in range(max_attempts):
        if attempt > 0:
            rfn = random.choice(_FIRST_NAMES)
            rln = random.choice(_LAST_NAMES)
            digits = 2 if attempt <= 2 else (3 if attempt <= 4 else 5)
            sfx = "".join(random.choices(string.digits, k=digits))
            fn_cur = rfn.title()
            ln_cur = rln.title()
            local_cur = f"{rfn}.{rln}{sfx}".lower()
            upn_cur = f"{local_cur}@{dom}".lower()
            if not keep_custom_disp:
                custom_disp = f"{fn_cur} {ln_cur}"

        mail_nick = re.sub(r"[^a-z0-9._-]", "", local_cur)[:60] or f"user{random.randint(1000,9999)}"
        payload: dict[str, Any] = {
            "accountEnabled": True,
            "displayName": custom_disp or f"{fn_cur} {ln_cur}".strip() or mail_nick,
            "mailNickname": mail_nick,
            "userPrincipalName": upn_cur,
            "usageLocation": "US",
            "passwordProfile": {
                "forceChangePasswordNextSignIn": False,
                "password": pwd,
            },
        }
        if include_name_parts:
            payload["givenName"] = fn_cur or "Alex"
            payload["surname"] = ln_cur or "Morgan"

        try:
            uobj = _graph_req(token, "/users", method="POST", payload=payload)
            gid = str(uobj.get("id") or "")
            lic_err = ""
            if chosen_sku and gid:
                for l_try in range(3):
                    try:
                        _graph_req(
                            token,
                            f"/users/{urllib.parse.quote(gid)}/assignLicense",
                            method="POST",
                            payload={"addLicenses": [{"skuId": chosen_sku, "disabledPlans": []}], "removeLicenses": []},
                        )
                        lic_err = ""
                        break
                    except GraphError as lexc:
                        lic_err = str(lexc)
                        if l_try < 2 and any(k in lic_err.lower() for k in ("429", "503", "504", "not found", "does not exist")):
                            time.sleep(1.5 * (l_try + 1))
                            continue
                        break
            return {
                "ok": bool(gid),
                "graph_user_id": gid,
                "user_principal_name": upn_cur,
                "display_name": payload["displayName"],
                "domain": dom,
                "password": pwd,
                "sku_id": chosen_sku,
                "sku_name": chosen_sku_name,
                "license_error": lic_err,
            }
        except GraphError as exc:
            last_err = str(exc)
            if _is_upn_collision_error(last_err) and attempt < max_attempts - 1:
                continue
            if any(k in last_err.lower() for k in ("429", "500", "502", "503", "504", "timeout")) and attempt < max_attempts - 1:
                time.sleep(min(2.0 * (attempt + 1), 15.0))
                continue
            return {
                "ok": False,
                "user_principal_name": upn_cur,
                "domain": dom,
                "error": last_err,
            }
    return {
        "ok": False,
        "user_principal_name": upn_cur,
        "domain": dom,
        "error": last_err or "Failed to create unique UPN after retries",
    }


def _graph_all(token: str, path: str, max_pages: int = 10) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    nxt = path
    pages = 0
    while nxt and pages < max_pages:
        data = _graph_req(token, nxt)
        out.extend(data.get("value") or [])
        nxt = data.get("@odata.nextLink") or ""
        pages += 1
    return out


def _graph_batch(
    token: str,
    requests_list: list[dict[str, Any]],
    *,
    chunk_size: int = 20,
    timeout: int = 45,
) -> dict[str, dict[str, Any]]:
    """Execute Microsoft Graph JSON $batch calls (20 ops/POST, parallel chunks, auto-retry on 429/503)."""
    if not requests_list:
        return {}
    chunks = [requests_list[i : i + chunk_size] for i in range(0, len(requests_list), chunk_size)]

    def _send_chunk(chunk: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        pending = list(chunk)
        for attempt in range(3):
            if not pending:
                break
            data = _graph_req(token, "/$batch", method="POST", payload={"requests": pending}, timeout=timeout)
            retry_ids: set[str] = set()
            max_wait = 0.0
            for resp in data.get("responses") or []:
                rid = str(resp.get("id") or "")
                st = int(resp.get("status") or 0)
                if st in (429, 503, 504) and attempt < 2:
                    retry_ids.add(rid)
                    ra = (resp.get("headers") or {}).get("Retry-After") or (resp.get("headers") or {}).get("retry-after")
                    try:
                        max_wait = max(max_wait, float(ra))
                    except Exception:
                        max_wait = max(max_wait, 1.2 * (attempt + 1))
                else:
                    out[rid] = resp
            if not retry_ids:
                break
            pending = [r for r in pending if str(r.get("id") or "") in retry_ids]
            time.sleep(min(max(max_wait, 0.6), 5.0))
        return out

    results: dict[str, dict[str, Any]] = {}
    if len(chunks) == 1:
        results.update(_send_chunk(chunks[0]))
    else:
        with ThreadPoolExecutor(max_workers=min(6, len(chunks))) as pool:
            for fut in as_completed([pool.submit(_send_chunk, ch) for ch in chunks]):
                results.update(fut.result())
    return results


def _account_token(account: dict[str, Any]) -> str:
    secret = decrypt_source_secret(account.get("client_secret_enc") or "")
    if not secret:
        raise GraphError("Office account client secret could not be decrypted")
    return _get_graph_token(account["tenant_id"], account["client_id"], secret)


def _generate_strong_password(length: int = 14) -> str:
    # Avoid '#' (PowerMTA config comment char), quotes, and whitespace
    safe_syms = "!@%&*+="
    upper = secrets.choice(string.ascii_uppercase)
    lower = secrets.choice(string.ascii_lowercase)
    digit = secrets.choice(string.digits)
    sym = secrets.choice(safe_syms)
    pool = string.ascii_letters + string.digits + safe_syms
    rest = "".join(secrets.choice(pool) for _ in range(max(8, length - 4)))
    chars = list(upper + lower + digit + sym + rest)
    random.shuffle(chars)
    return "".join(chars)


def _pick_exchange_sku(token: str, requested_sku_id: str = "", *, cache_key: str = "") -> tuple[str, str]:
    ck = (cache_key or token[-24:], str(requested_sku_id or "").strip())
    now = time.time()
    with _SKU_CACHE_LOCK:
        hit = _SKU_CACHE.get(ck)
        if hit and hit[0] > now:
            return hit[1], hit[2]

    skus = _graph_all(token, "/subscribedSkus", max_pages=3)
    res_sku, res_name = "", ""
    if requested_sku_id:
        for s in skus:
            if str(s.get("skuId") or "") == requested_sku_id:
                res_sku, res_name = requested_sku_id, str(s.get("skuPartNumber") or requested_sku_id)
                break
        if not res_sku:
            res_sku, res_name = requested_sku_id, requested_sku_id
    else:
        candidates = []
        for s in skus:
            if str(s.get("capabilityStatus") or "").lower() != "enabled":
                continue
            prepaid = int((s.get("prepaidUnits") or {}).get("enabled") or 0)
            consumed = int(s.get("consumedUnits") or 0)
            avail = prepaid - consumed
            if avail <= 0:
                continue
            part = str(s.get("skuPartNumber") or "")
            plans = [str(p.get("servicePlanName") or "").upper() for p in (s.get("servicePlans") or [])]
            has_exo = any("EXCHANGE" in p for p in plans) or any(h in part.upper() for h in _EXCHANGE_SKU_HINTS)
            if has_exo:
                candidates.append((avail, str(s.get("skuId") or ""), part))
        if candidates:
            candidates.sort(key=lambda x: x[0], reverse=True)
            res_sku, res_name = candidates[0][1], candidates[0][2]

    if res_sku:
        with _SKU_CACHE_LOCK:
            _SKU_CACHE[ck] = (now + 600.0, res_sku, res_name)
    return res_sku, res_name


_ACCOUNT_SKUS_CACHE: dict[int, tuple[float, list[dict[str, Any]]]] = {}
_ACCOUNT_SKUS_REFRESHING: set[int] = set()


def invalidate_office_account_skus(account_id: int | None = None) -> None:
    with _SKU_CACHE_LOCK:
        if account_id is None:
            _ACCOUNT_SKUS_CACHE.clear()
        else:
            _ACCOUNT_SKUS_CACHE.pop(int(account_id), None)


def _format_cached_licenses_json(account: dict[str, Any]) -> list[dict[str, Any]]:
    cached = account.get("licenses_json") or []
    out: list[dict[str, Any]] = []
    for c in cached:
        if not isinstance(c, dict):
            continue
        sid = str(c.get("sku_id") or c.get("skuId") or "").strip()
        part = str(c.get("name") or c.get("sku_part") or c.get("skuPartNumber") or "").strip()
        if not sid and not part:
            continue
        tot = int(c.get("total") or 0)
        used = int(c.get("used") or 0)
        avail = int(c.get("available")) if c.get("available") is not None else max(0, tot - used)
        out.append({
            "sku_id": sid,
            "sku_part": part,
            "status": str(c.get("status") or "Enabled"),
            "total": tot,
            "used": used,
            "available": max(0, avail),
        })
    return sorted(out, key=lambda x: x["available"], reverse=True)


def _fetch_live_office_skus(account: dict[str, Any]) -> list[dict[str, Any]]:
    token = _account_token(account)
    skus = _graph_all(token, "/subscribedSkus", max_pages=3)
    out = []
    for s in skus:
        prepaid = int((s.get("prepaidUnits") or {}).get("enabled") or 0)
        consumed = int(s.get("consumedUnits") or 0)
        out.append({
            "sku_id": str(s.get("skuId") or ""),
            "sku_part": str(s.get("skuPartNumber") or ""),
            "status": str(s.get("capabilityStatus") or ""),
            "total": prepaid,
            "used": consumed,
            "available": max(0, prepaid - consumed),
        })
    return sorted(out, key=lambda x: x["available"], reverse=True)


def _bg_refresh_office_skus(aid: int) -> None:
    try:
        acc = get_office_account(aid, include_secrets=True)
        if not acc:
            return
        fresh = _fetch_live_office_skus(acc)
        if fresh:
            with _SKU_CACHE_LOCK:
                _ACCOUNT_SKUS_CACHE[aid] = (time.time() + 300.0, fresh)
    except Exception:
        pass
    finally:
        with _SKU_CACHE_LOCK:
            _ACCOUNT_SKUS_REFRESHING.discard(aid)


def get_office_account_skus(account_id: int, force_refresh: bool = False) -> list[dict[str, Any]]:
    aid = int(account_id)
    now = time.time()
    if not force_refresh:
        with _SKU_CACHE_LOCK:
            hit = _ACCOUNT_SKUS_CACHE.get(aid)
            if hit and hit[0] > now:
                return [dict(x) for x in hit[1]]

    account = get_office_account(aid, include_secrets=True)
    if not account:
        raise ValueError("Office account not found")

    # Fast cold-start path: if mailflow_jm already has valid licenses_json with sku_id,
    # return immediately (<3ms) and refresh live Graph counts asynchronously in the background.
    if not force_refresh:
        pre = _format_cached_licenses_json(account)
        if pre and any(x.get("sku_id") for x in pre):
            should_spawn = False
            with _SKU_CACHE_LOCK:
                _ACCOUNT_SKUS_CACHE[aid] = (now + 45.0, pre)
                if aid not in _ACCOUNT_SKUS_REFRESHING:
                    _ACCOUNT_SKUS_REFRESHING.add(aid)
                    should_spawn = True
            if should_spawn:
                threading.Thread(
                    target=_bg_refresh_office_skus,
                    args=(aid,),
                    daemon=True,
                    name=f"sku-refresh-{aid}",
                ).start()
            return [dict(x) for x in pre]

    try:
        out = _fetch_live_office_skus(account)
        with _SKU_CACHE_LOCK:
            _ACCOUNT_SKUS_CACHE[aid] = (time.time() + 300.0, out)
        return [dict(x) for x in out]
    except Exception:
        pre = _format_cached_licenses_json(account)
        if pre:
            with _SKU_CACHE_LOCK:
                _ACCOUNT_SKUS_CACHE[aid] = (time.time() + 60.0, pre)
        return pre


def provision_and_test_office_account(
    *,
    account_id: int,
    server_ids: list[int],
    users_per_domain: int = 1,
    domains: list[str] | None = None,
    include_onmicrosoft: bool = False,
    sku_id: str = "",
    distribute_mode: str = "replicate",
    mailbox_ids: list[int] | None = None,
    custom_emails: list[str] | None = None,
    test_config: dict[str, Any] | None = None,
    created_by: str = "admin",
    display_name: Any = "",
) -> dict[str, Any]:
    """Create N Office 365 users per verified domain, deploy isolated PMTA SMTP VMTAs, and queue a test run."""
    account = get_office_account(account_id, include_secrets=True)
    if not account:
        raise ValueError("Office account not found")
    if not server_ids:
        raise ValueError("Select at least one PowerMTA server")

    servers = []
    for sid in server_ids:
        s = get_server(int(sid), include_secrets=True)
        if s:
            servers.append(s)
    if not servers:
        raise ValueError("No valid PowerMTA servers selected")

    # Resolve target verified domains
    db_domains = list_office_domains(account_id, verified_only=True)
    avail_domains = list(dict.fromkeys(str(d["domain"]).strip().lower() for d in db_domains if d.get("domain")))
    if not include_onmicrosoft:
        custom_only = [d for d in avail_domains if not d.endswith(".onmicrosoft.com")]
        avail_domains = custom_only or avail_domains

    if domains:
        wanted = {str(d).strip().lower() for d in domains if str(d).strip()}
        target_domains = list(dict.fromkeys(d for d in avail_domains if d in wanted)) or sorted(wanted)
    else:
        target_domains = avail_domains

    if not target_domains:
        raise ValueError("No verified domains found on this Office account")

    n_per_dom = max(1, min(int(users_per_domain or 1), 10))
    token = _account_token(account)
    chosen_sku, chosen_sku_name = _pick_exchange_sku(token, sku_id)

    # Fetch existing tenant UPNs once so clean first.last@domain names never collide
    try:
        existing_graph = _graph_all(token, "/users?$select=userPrincipalName&$top=999", max_pages=3)
        existing_upns = {str(u.get("userPrincipalName") or "").strip().lower() for u in existing_graph if u.get("userPrincipalName")}
    except Exception:
        existing_upns = set()

    # Create users in parallel via Graph API (matching mailflow-jm naming & profile fields)
    planned = _plan_clean_office_users(target_domains, n_per_dom, existing_upns, display_name=display_name)

    created_users: list[dict[str, Any]] = []
    creation_errors: list[dict[str, Any]] = []

    def _create_user(spec: dict[str, Any]) -> dict[str, Any]:
        return _create_graph_user_with_retry(
            token,
            spec,
            chosen_sku=chosen_sku,
            chosen_sku_name=chosen_sku_name,
            include_name_parts=True,
        )

    with ThreadPoolExecutor(max_workers=min(10, max(1, len(planned)))) as pool:
        futs = [pool.submit(_create_user, p) for p in planned]
        for fut in as_completed(futs):
            res = fut.result()
            if res.get("ok"):
                created_users.append(res)
            else:
                creation_errors.append(res)

    if not created_users:
        raise RuntimeError(
            f"Failed to create Office 365 users: {creation_errors[0].get('error') if creation_errors else 'Unknown Graph error'}"
        )

    # Deploy isolated SMTP VMTAs to selected PowerMTA server(s) IN PARALLEL (no dead sleep before deploy!)
    deploy_results = []
    explicit_targets: list[dict[str, Any]] = []
    user_server_map: dict[str, list[dict[str, Any]]] = {u["user_principal_name"]: [] for u in created_users}

    srv_jobs: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []
    for s_idx, srv in enumerate(servers):
        assigned = (
            [u for i, u in enumerate(created_users) if i % len(servers) == s_idx]
            if distribute_mode == "split" and len(servers) > 1
            else list(created_users)
        )
        if assigned:
            srv_jobs.append((srv, assigned))

    with ThreadPoolExecutor(max_workers=min(8, max(1, len(srv_jobs)))) as pool:
        fut_map = {pool.submit(deploy_office_test_vmtas_to_server, srv, assigned): srv for srv, assigned in srv_jobs}
        for fut in as_completed(fut_map):
            srv = fut_map[fut]
            dres = fut.result()
            deploy_results.append({
                "server_id": int(srv["id"]),
                "server_name": srv.get("name", ""),
                "ok": dres["ok"],
                "deployed_count": len(dres.get("deployed") or []),
                "message": dres.get("message", ""),
            })
            for d in dres.get("deployed") or []:
                user_server_map.setdefault(d["user_principal_name"], []).append({
                    "server_id": d["server_id"],
                    "server_name": d["server_name"],
                    "vmta_name": d["vmta_name"],
                    "conf_file": d["conf_file"],
                    "active": True,
                })
                explicit_targets.append({
                    "server_id": d["server_id"],
                    "server_name": d["server_name"],
                    "server_ip": d["sending_ip"],
                    "vmta_id": None,
                    "vmta_name": d["vmta_name"],
                    "vmta_type": "office",
                    "route_type": "office365-smtp-test",
                    "sending_ip": d["sending_ip"],
                    "rdns": d["vmta_name"],
                    "sending_domain": d["domain"],
                    "smtp_user": d["user_principal_name"],
                    "smtp_host": "smtp.office365.com",
                })

    # Queue test run (only if destinations provided or active mailboxes exist)
    run_row = None
    run_error = ""
    if not explicit_targets:
        failed_msgs = [f"{r['server_name']}: {r['message']}" for r in deploy_results if not r.get("ok")]
        raise RuntimeError(
            "PowerMTA failed to load the Office test VMTAs: " + ("; ".join(failed_msgs) or "Check PMTA config/reload")
        )
    try:
        run_row = create_test_run(
            name=f"Office 365 SMTP Test — {account['name']} ({len(created_users)} users, {len(servers)} srv)",
            scope_type="office",
            scope_filter={
                "office_account_id": account_id,
                "server_ids": [int(s["id"]) for s in servers],
                "domains": target_domains,
            },
            mailbox_ids=mailbox_ids,
            custom_emails=custom_emails,
            explicit_targets=explicit_targets,
            config=test_config or {},
            created_by=created_by,
            office_account_id=account_id,
        )
    except Exception as exc:
        run_error = str(exc)

    # Save created Office test users into our isolated DB (never writing to mailflow_jm)
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            for u in created_users:
                cur.execute(
                    """
                    INSERT INTO office_test_users (
                        account_id, account_name, domain, graph_user_id,
                        user_principal_name, display_name, sku_id, sku_name,
                        password_enc, deployed_servers, last_test_run_id, status
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'active')
                    """,
                    (
                        int(account_id),
                        str(account.get("name") or ""),
                        u["domain"],
                        u["graph_user_id"],
                        u["user_principal_name"],
                        u["display_name"],
                        u["sku_id"],
                        u["sku_name"],
                        encrypt_app_secret(u["password"]),
                        psycopg2.extras.Json(user_server_map.get(u["user_principal_name"]) or []),
                        run_row["id"] if run_row else None,
                    ),
                )

    return {
        "ok": True,
        "account_id": account_id,
        "account_name": account.get("name"),
        "domains_targeted": len(target_domains),
        "users_created": len(created_users),
        "creation_errors": creation_errors,
        "deploy_results": deploy_results,
        "test_run": run_row,
        "test_run_error": run_error,
    }


def _deployed_entry_transport(entry: dict[str, Any]) -> str:
    tr = str(entry.get("transport") or "").strip().lower()
    if tr in ("graph", "office_graph", "oauth2-graph"):
        return "graph"
    vname = str(entry.get("vmta_name") or "").strip().lower()
    if vname.startswith(f"{OFFICE_TEST_VMTA_PREFIX.lower()}-g-"):
        return "graph"
    return "smtp"


def create_office_test_users_only(
    *,
    account_id: int,
    server_ids: list[int],
    users_per_domain: int = 1,
    domains: list[str] | None = None,
    include_onmicrosoft: bool = False,
    sku_id: str = "",
    distribute_mode: str = "replicate",
    deploy_vmtas: bool = True,
    transport: str = "smtp",
    display_name: Any = "",
) -> dict[str, Any]:
    """Fast parallel creation of Office 365 users + isolated PowerMTA VMTAs (SMTP or Graph API on selected server(s))."""
    account = get_office_account(account_id, include_secrets=True)
    if not account:
        raise ValueError("Office account not found")
    tr_mode = "graph" if str(transport or "").strip().lower() in ("graph", "office_graph", "oauth2-graph") else "smtp"
    servers: list[dict[str, Any]] = []
    if deploy_vmtas or tr_mode == "graph":
        if not server_ids:
            raise ValueError("Select at least one PowerMTA server")
        servers = [s for sid in server_ids if (s := get_server(int(sid), include_secrets=True))]
        if not servers:
            raise ValueError("No valid PowerMTA servers selected")

    db_domains = list_office_domains(account_id, verified_only=True)
    avail_domains = list(dict.fromkeys(str(d["domain"]).strip().lower() for d in db_domains if d.get("domain")))
    if not include_onmicrosoft:
        custom_only = [d for d in avail_domains if not d.endswith(".onmicrosoft.com")]
        avail_domains = custom_only or avail_domains

    if domains:
        wanted = {str(d).strip().lower() for d in domains if str(d).strip()}
        target_domains = list(dict.fromkeys(d for d in avail_domains if d in wanted)) or sorted(wanted)
    else:
        target_domains = avail_domains

    if not target_domains:
        raise ValueError("Check at least one verified domain to create Office user(s).")

    n_per_dom = max(1, min(int(users_per_domain or 1), 10))
    token = _account_token(account)
    chosen_sku, chosen_sku_name = _pick_exchange_sku(token, sku_id)

    try:
        existing_graph = _graph_all(token, "/users?$select=userPrincipalName&$top=999", max_pages=3)
        existing_upns = {str(u.get("userPrincipalName") or "").strip().lower() for u in existing_graph if u.get("userPrincipalName")}
    except Exception:
        existing_upns = set()

    planned = _plan_clean_office_users(target_domains, n_per_dom, existing_upns, display_name=display_name)

    created_users: list[dict[str, Any]] = []
    creation_errors: list[dict[str, Any]] = []

    def _create_user(spec: dict[str, Any]) -> dict[str, Any]:
        return _create_graph_user_with_retry(
            token,
            spec,
            chosen_sku=chosen_sku,
            chosen_sku_name=chosen_sku_name,
            include_name_parts=True,
        )

    with ThreadPoolExecutor(max_workers=min(10, max(1, len(planned)))) as pool:
        for fut in as_completed([pool.submit(_create_user, p) for p in planned]):
            res = fut.result()
            if res.get("ok"):
                created_users.append(res)
            else:
                creation_errors.append(res)

    if not created_users:
        raise RuntimeError(
            f"Failed to create Office 365 users: {creation_errors[0].get('error') if creation_errors else 'Unknown Graph error'}"
        )

    deploy_results = []
    user_server_map: dict[str, list[dict[str, Any]]] = {u["user_principal_name"]: [] for u in created_users}
    if (deploy_vmtas or tr_mode == "graph") and servers:
        srv_jobs: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []
        for s_idx, srv in enumerate(servers):
            assigned = (
                [u for i, u in enumerate(created_users) if i % len(servers) == s_idx]
                if distribute_mode == "split" and len(servers) > 1
                else list(created_users)
            )
            if assigned:
                srv_jobs.append((srv, assigned))

        acct_tenant = str(account.get("tenant_id") or "common").strip()
        acct_cid = str(account.get("client_id") or "").strip()
        acct_csec = decrypt_source_secret(account.get("client_secret_enc") or "")

        def _deploy_srv(srv: dict[str, Any], assigned_users: list[dict[str, Any]]) -> list[dict[str, Any]]:
            """Deploy BOTH isolated SMTP and Graph API VMTAs onto each server so users work in either mode."""
            out_list: list[dict[str, Any]] = []
            # Run primary requested transport first, then companion transport on the same server sequentially
            # (shares SSH connection cleanly while running different servers in parallel).
            order = ("graph", "smtp") if tr_mode == "graph" else ("smtp", "graph")
            for kind in order:
                if kind == "graph":
                    dres = deploy_office_graph_vmtas_to_server(
                        srv,
                        assigned_users,
                        tenant_id=acct_tenant,
                        client_id=acct_cid,
                        client_secret=acct_csec,
                    )
                else:
                    dres = deploy_office_test_vmtas_to_server(srv, assigned_users)
                out_list.append({"kind": kind, "res": dres})
            return out_list

        with ThreadPoolExecutor(max_workers=min(8, max(1, len(srv_jobs)))) as pool:
            fut_map = {pool.submit(_deploy_srv, srv, assigned): srv for srv, assigned in srv_jobs}
            for fut in as_completed(fut_map):
                srv = fut_map[fut]
                pair_res = fut.result()
                primary_ok = False
                primary_msg = ""
                deployed_both: list[dict[str, Any]] = []
                secondary_warn = ""
                for item in pair_res:
                    kind = item["kind"]
                    dres = item["res"]
                    if kind == tr_mode:
                        primary_ok = bool(dres.get("ok"))
                        primary_msg = str(dres.get("message") or "")
                    elif not dres.get("ok"):
                        secondary_warn = f"{kind.upper()} VMTA warning: {dres.get('message', '')}"
                    for d in dres.get("deployed") or []:
                        dep_entry = {
                            "server_id": d["server_id"],
                            "server_name": d["server_name"],
                            "vmta_name": d["vmta_name"],
                            "conf_file": d["conf_file"],
                            "transport": d.get("transport") or kind,
                            "active": True,
                        }
                        deployed_both.append(dep_entry)
                        user_server_map.setdefault(d["user_principal_name"], []).append(dep_entry)
                msg_txt = primary_msg or ("Deployed SMTP + Graph VMTAs" if primary_ok else "Deploy failed")
                if secondary_warn:
                    msg_txt = f"{msg_txt} ({secondary_warn})"
                deploy_results.append({
                    "server_id": int(srv["id"]),
                    "server_name": srv.get("name", ""),
                    "ok": primary_ok,
                    "deployed_count": len(deployed_both),
                    "message": msg_txt[:340],
                    "transport": "smtp+graph",
                })

    with get_app_conn() as conn:
        with conn.cursor() as cur:
            for u in created_users:
                cur.execute(
                    """
                    INSERT INTO office_test_users (
                        account_id, account_name, domain, graph_user_id,
                        user_principal_name, display_name, sku_id, sku_name,
                        password_enc, deployed_servers, user_purpose, status
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'test', 'active')
                    """,
                    (
                        int(account_id),
                        str(account.get("name") or ""),
                        u["domain"],
                        u["graph_user_id"],
                        u["user_principal_name"],
                        u["display_name"],
                        u["sku_id"],
                        u["sku_name"],
                        encrypt_app_secret(u["password"]),
                        psycopg2.extras.Json(user_server_map.get(u["user_principal_name"]) or []),
                    ),
                )

    return {
        "ok": True,
        "account_id": account_id,
        "account_name": account.get("name"),
        "domains_targeted": len(target_domains),
        "users_created": len(created_users),
        "creation_errors": creation_errors,
        "deploy_results": deploy_results,
        "users": list_created_office_test_users(account_id=account_id, limit=500),
    }


def is_office_account_warmed_up(account_id: int) -> tuple[bool, str]:
    """Return (is_warmed_up, account_name) using Main App account_label with PMTA Pulse bookmark fallback."""
    aid = int(account_id)
    account = get_office_account(aid, include_secrets=False)
    if not account:
        raise ValueError(f"Office account #{aid} not found")
    name = str(account.get("name") or f"Account #{aid}").strip()
    lbl = str(account.get("account_label") or "").strip().lower()
    if lbl == "warmed_up":
        return True, name
    if lbl:
        return False, name
    bm_status = ""
    try:
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT status FROM office_warmup_bookmarks WHERE account_id = %s LIMIT 1",
                    (aid,),
                )
                row = cur.fetchone()
                if row and row[0]:
                    bm_status = str(row[0]).strip().lower()
    except Exception:
        bm_status = ""
    return (bm_status == "warmed_up"), name


def assert_office_account_warmed_up(account_id: int, action: str = "create users") -> None:
    warmed, name = is_office_account_warmed_up(account_id)
    if not warmed:
        raise ValueError(
            f"Office account '{name}' is not marked as Warmed Up yet. "
            f"Only accounts marked as Warmed Up can {action}."
        )


def _sync_account_label_to_main_app(account_id: int, account_label: str) -> bool:
    """Sync Warmed Up / Warming Up label back to Main App office_accounts.account_label."""
    import hashlib
    import hmac
    import os
    from app.config import SOURCE_ENCRYPTION_KEY

    key_src = str(SOURCE_ENCRYPTION_KEY or "").strip()
    if not key_src:
        log.warning("Cannot sync account_label to Main App for account %s: SOURCE_ENCRYPTION_KEY empty", account_id)
        return False
    base = os.getenv("MAILFLOW_INTERNAL_URL", "http://mailflow-jm:5000").rstrip("/")
    sig = hmac.new(key_src.encode("utf-8"), b"pmta-pulse-internal-bridge", hashlib.sha256).hexdigest()
    try:
        r = requests.post(
            f"{base}/api/jm/internal/office/set-label",
            json={"account_id": int(account_id), "account_label": str(account_label or "").strip().lower()},
            headers={"X-Internal-Key": sig, "Content-Type": "application/json"},
            timeout=10,
        )
        if r.status_code >= 400:
            log.warning(
                "Main App rejected account_label sync for account %s (%s): %s",
                account_id, r.status_code, (r.text or "")[:200],
            )
            return False
        return True
    except Exception as exc:
        log.warning("Could not sync account_label to Main App for account %s: %s", account_id, exc)
        return False


def create_office_multi_test_users(
    *,
    accounts_plan: list[dict[str, Any]],
    server_ids: list[int],
    users_per_domain: int = 1,
    distribute_mode: str = "replicate",
    deploy_vmtas: bool = True,
    transport: str = "smtp",
    display_name: Any = "",
) -> dict[str, Any]:
    """Create Office 365 test users + isolated PMTA VMTAs across 1 or multiple Warmed Up accounts at once."""
    from app.discovery import assert_office_account_not_paused

    if not accounts_plan or not isinstance(accounts_plan, list):
        raise ValueError("Select at least one Warmed Up Office account and domain.")
    tr_mode = "graph" if str(transport or "").strip().lower() in ("graph", "office_graph", "oauth2-graph") else "smtp"
    clean_sids = [int(x) for x in (server_ids or []) if str(x).isdigit()]
    if (deploy_vmtas or tr_mode == "graph") and not clean_sids:
        raise ValueError("Select at least one PowerMTA server.")

    normalized: list[dict[str, Any]] = []
    seen_aids: set[int] = set()
    for entry in accounts_plan:
        if not isinstance(entry, dict):
            continue
        raw_aid = entry.get("account_id")
        if not str(raw_aid or "").isdigit():
            continue
        aid = int(raw_aid)
        if aid in seen_aids:
            continue
        doms = sorted({
            str(d).strip().lower().rstrip(".")
            for d in (entry.get("domains") or [])
            if str(d or "").strip() and "." in str(d)
        })
        if not doms:
            continue
        seen_aids.add(aid)
        normalized.append({
            "account_id": aid,
            "domains": doms,
            "sku_id": str(entry.get("sku_id") or "").strip(),
        })

    if not normalized:
        raise ValueError("Select at least one verified domain across your chosen Warmed Up account(s).")

    # Pre-validate ALL accounts (paused + warmed up) before creating a single user
    acct_names: dict[int, str] = {}
    for item in normalized:
        aid = item["account_id"]
        assert_office_account_not_paused(aid, "create Office test users")
        warmed, nm = is_office_account_warmed_up(aid)
        if not warmed:
            raise ValueError(
                f"Office account '{nm}' is not marked as Warmed Up yet. "
                "Only accounts marked as Warmed Up can create Office test users."
            )
        acct_names[aid] = nm

    per_account: list[dict[str, Any]] = []
    all_deploy_results: list[dict[str, Any]] = []
    total_users_created = 0
    total_domains = 0

    for item in normalized:
        aid = item["account_id"]
        doms = item["domains"]
        aname = acct_names.get(aid, f"Account #{aid}")
        try:
            res = create_office_test_users_only(
                account_id=aid,
                server_ids=clean_sids,
                users_per_domain=int(users_per_domain or 1),
                domains=doms,
                sku_id=item["sku_id"],
                distribute_mode=distribute_mode,
                deploy_vmtas=deploy_vmtas,
                transport=tr_mode,
                display_name=display_name,
            )
            uc = int(res.get("users_created") or 0)
            total_users_created += uc
            total_domains += len(doms)
            dres_list = res.get("deploy_results") or []
            for d in dres_list:
                d_copy = dict(d)
                d_copy["account_id"] = aid
                d_copy["account_name"] = aname
                all_deploy_results.append(d_copy)
            per_account.append({
                "account_id": aid,
                "account_name": aname,
                "ok": True,
                "domains_targeted": len(doms),
                "users_created": uc,
                "creation_errors": res.get("creation_errors") or [],
                "deploy_results": dres_list,
                "error": "",
            })
        except Exception as exc:
            per_account.append({
                "account_id": aid,
                "account_name": aname,
                "ok": False,
                "domains_targeted": len(doms),
                "users_created": 0,
                "creation_errors": [],
                "deploy_results": [],
                "error": str(exc)[:300],
            })

    any_ok = any(x["ok"] for x in per_account)
    return {
        "ok": any_ok,
        "accounts_count": len(normalized),
        "domains_targeted": total_domains,
        "users_created": total_users_created,
        "per_account": per_account,
        "deploy_results": all_deploy_results,
    }


def _ensure_users_transport_on_servers(
    user_rows: list[dict[str, Any]],
    want_tr: str,
    sid_set: set[int],
    srv_map: dict[int, dict[str, Any]],
) -> None:
    """Bidirectional Graph <-> SMTP bridge for existing users.

    If an active user already lives on a checked server via the opposite transport
    (e.g. created under Graph API and now tested under SMTP, or vice-versa), deploy
    the missing companion VMTA ONLY onto that exact server and persist it to DB.
    Never deploys onto servers where the user has no existing deployment.
    """
    want = "graph" if str(want_tr or "").strip().lower() == "graph" else "smtp"

    # Quick parallel check on target servers to self-heal any pmtatest-*.conf files missing from disk
    # (e.g. if a server was restarted or an older Main App reload stripped them before protection was added).
    live_confs_by_sid: dict[int, set[str] | None] = {}
    check_sids = [sid for sid in sorted(sid_set) if sid in srv_map]
    if check_sids:
        from app.pmta_client import get_ssh_client as _pulse_ssh, run_ssh as _pulse_run_ssh

        def _list_live_confs(sid: int) -> tuple[int, set[str] | None]:
            try:
                cli = _pulse_ssh(srv_map[sid])
                code, out = _pulse_run_ssh(
                    cli,
                    f"ls -1 /etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-*.conf 2>/dev/null || true",
                    timeout=12,
                )
                if code != 0:
                    return sid, None
                names = {ln.strip().rsplit("/", 1)[-1] for ln in (out or "").splitlines() if ln.strip().endswith(".conf")}
                return sid, names
            except Exception as exc:
                log.warning("Live VMTA presence check skipped on server %s: %s", sid, exc)
                return sid, None

        with ThreadPoolExecutor(max_workers=min(8, len(check_sids))) as _cpool:
            for sid, names in _cpool.map(_list_live_confs, check_sids):
                live_confs_by_sid[sid] = names

    # Group missing deployments (cross-transport OR missing on disk) by (account_id, server_id)
    missing_jobs: dict[tuple[int, int], list[dict[str, Any]]] = {}
    uid_row_map: dict[int, dict[str, Any]] = {}
    for u in user_rows:
        uid = int(u.get("id") or 0)
        aid = int(u.get("account_id") or 0)
        upn = str(u.get("user_principal_name") or "").strip().lower()
        if not uid or not aid or not upn:
            continue
        deps = [d for d in (u.get("deployed_servers") or []) if d and d.get("active", True) and d.get("vmta_name")]
        has_want_sids: set[int] = set()
        missing_on_disk_sids: set[int] = set()
        for d in deps:
            if _deployed_entry_transport(d) != want:
                continue
            dsid = int(d.get("server_id") or 0)
            has_want_sids.add(dsid)
            live_set = live_confs_by_sid.get(dsid)
            if live_set is not None:
                vname = str(d.get("vmta_name") or "").strip()
                expected_file = f"{vname}.conf"
                if expected_file not in live_set:
                    missing_on_disk_sids.add(dsid)
        has_other_sids = {int(d.get("server_id") or 0) for d in deps if _deployed_entry_transport(d) != want}
        need_sids = ((has_other_sids - has_want_sids) | missing_on_disk_sids) & sid_set
        if not need_sids:
            continue
        pw = ""
        try:
            pw = decrypt_app_secret(str(u.get("password_enc") or ""))
        except Exception:
            pw = ""
        if not pw:
            continue
        uid_row_map[uid] = u
        for sid in sorted(need_sids):
            if sid not in srv_map:
                continue
            missing_jobs.setdefault((aid, sid), []).append({
                "id": uid,
                "user_principal_name": upn,
                "domain": str(u.get("domain") or ""),
                "password": pw,
            })

    if not missing_jobs:
        return

    acct_cache: dict[int, dict[str, Any]] = {}
    for aid, _ in missing_jobs:
        if aid not in acct_cache:
            acct_cache[aid] = get_office_account(aid, include_secrets=True) or {}

    def _deploy_pair(aid: int, sid: int, ulist: list[dict[str, Any]]) -> tuple[int, list[dict[str, Any]]]:
        srv = srv_map[sid]
        acc = acct_cache.get(aid) or {}
        if want == "graph":
            dres = deploy_office_graph_vmtas_to_server(
                srv,
                ulist,
                tenant_id=str(acc.get("tenant_id") or "common").strip(),
                client_id=str(acc.get("client_id") or "").strip(),
                client_secret=decrypt_source_secret(acc.get("client_secret_enc") or ""),
            )
        else:
            dres = deploy_office_test_vmtas_to_server(srv, ulist)
        if not dres.get("ok"):
            log.warning(
                "Cross-transport %s VMTA deploy failed for account %s on server %s: %s",
                want,
                aid,
                srv.get("name"),
                dres.get("message"),
            )
            return sid, []
        return sid, list(dres.get("deployed") or [])

    upn_to_uid: dict[tuple[int, str], int] = {}
    for (aid, _), ulist in missing_jobs.items():
        for uitem in ulist:
            upn_to_uid[(aid, uitem["user_principal_name"].lower())] = int(uitem["id"])

    new_entries_by_uid: dict[int, list[dict[str, Any]]] = {}
    with ThreadPoolExecutor(max_workers=min(8, max(1, len(missing_jobs)))) as pool:
        fmap = {pool.submit(_deploy_pair, aid, sid, ulist): (aid, sid) for (aid, sid), ulist in missing_jobs.items()}
        for fut in as_completed(fmap):
            aid, sid = fmap[fut]
            _, dep_list = fut.result()
            for d in dep_list:
                upn_l = str(d.get("user_principal_name") or "").strip().lower()
                uid = upn_to_uid.get((aid, upn_l))
                if not uid:
                    continue
                new_entries_by_uid.setdefault(uid, []).append({
                    "server_id": int(d["server_id"]),
                    "server_name": str(d.get("server_name") or ""),
                    "vmta_name": str(d["vmta_name"]),
                    "conf_file": str(d.get("conf_file") or ""),
                    "transport": d.get("transport") or want,
                    "active": True,
                })

    if not new_entries_by_uid:
        return

    with get_app_conn() as conn:
        with conn.cursor() as cur:
            for uid, added in new_entries_by_uid.items():
                u = uid_row_map.get(uid)
                if not u:
                    continue
                cur_deps = list(u.get("deployed_servers") or [])
                existing_keys = {
                    (int(x.get("server_id") or 0), str(x.get("vmta_name") or "").strip())
                    for x in cur_deps
                    if isinstance(x, dict)
                }
                changed = False
                for entry in added:
                    k = (int(entry["server_id"]), entry["vmta_name"])
                    if k not in existing_keys:
                        cur_deps.append(entry)
                        existing_keys.add(k)
                        changed = True
                if changed:
                    u["deployed_servers"] = cur_deps
                    cur.execute(
                        "UPDATE office_test_users SET deployed_servers = %s WHERE id = %s",
                        (psycopg2.extras.Json(cur_deps), int(uid)),
                    )


def test_existing_office_users(
    *,
    account_id: int,
    server_ids: list[int],
    domains: list[str] | None = None,
    user_ids: list[int] | None = None,
    mailbox_ids: list[int] | None = None,
    custom_emails: list[str] | None = None,
    test_config: dict[str, Any] | None = None,
    created_by: str = "admin",
) -> dict[str, Any]:
    """Run a full PMTA + IMAP Inbox/Spam/SCL test using EXISTING Office 365 users without creating new ones."""
    assert_office_account_warmed_up(account_id, "run Office SMTP tests")
    account = get_office_account(account_id, include_secrets=False)
    if not account:
        raise ValueError("Office account not found")
    sids = [int(x) for x in (server_ids or []) if str(x).isdigit()]
    if not sids:
        raise ValueError("Select at least one PowerMTA server")
    sid_set = set(sids)
    srv_map = {int(s["id"]): s for s in list_servers(include_secrets=True) if int(s["id"]) in sid_set}
    if not srv_map:
        raise ValueError("No valid PowerMTA servers selected")

    uids = [int(x) for x in (user_ids or []) if str(x).isdigit()]
    dom_set = {str(d).strip().lower() for d in (domains or []) if str(d).strip()}

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if uids:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s AND id = ANY(%s) AND status = 'active' ORDER BY id DESC",
                    (int(account_id), uids),
                )
            elif dom_set:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s AND LOWER(domain) = ANY(%s) AND status = 'active' ORDER BY id DESC",
                    (int(account_id), list(dom_set)),
                )
            else:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s AND status = 'active' ORDER BY id DESC",
                    (int(account_id),),
                )
            user_rows = rows_to_list(cur.fetchall())

    if not user_rows:
        raise ValueError("No existing Office test users found for the selected domain(s). Click 'Create New Office User(s) & VMTAs' first.")

    # Auto-bridge Graph-created users onto SMTP on the same server(s) where they are already deployed
    _ensure_users_transport_on_servers(user_rows, "smtp", sid_set, srv_map)

    # NEVER auto-deploy VMTAs onto servers the user did not create them on.
    # Strictly send ONLY from (user, server) pairs where an active SMTP VMTA is already deployed.
    explicit_targets: list[dict[str, Any]] = []
    seen_target: set[tuple[int, str]] = set()
    used_sids: set[int] = set()
    used_uids: set[int] = set()
    deployed_smtp_names: set[str] = set()
    for u in user_rows:
        deployed = u.get("deployed_servers") or []
        for d in deployed:
            if not d.get("active", True) or _deployed_entry_transport(d) != "smtp":
                continue
            sid = int(d.get("server_id") or 0)
            vname = str(d.get("vmta_name") or "").strip()
            if not vname:
                continue
            if d.get("server_name"):
                deployed_smtp_names.add(str(d["server_name"]))
            if sid not in sid_set:
                continue
            key = (sid, vname)
            if key in seen_target:
                continue
            seen_target.add(key)
            used_sids.add(sid)
            used_uids.add(int(u["id"]))
            srv = srv_map.get(sid) or {}
            explicit_targets.append({
                "server_id": sid,
                "server_name": str(d.get("server_name") or srv.get("name") or ""),
                "server_ip": str(srv.get("main_ip") or ""),
                "vmta_id": None,
                "vmta_name": vname,
                "vmta_type": "office",
                "route_type": "office365-smtp-test",
                "sending_ip": str(srv.get("main_ip") or ""),
                "rdns": vname,
                "sending_domain": str(u.get("domain") or ""),
                "smtp_user": str(u.get("user_principal_name") or ""),
                "smtp_host": "smtp.office365.com",
            })

    if not explicit_targets:
        if deployed_smtp_names:
            avail = ", ".join(sorted(deployed_smtp_names))
            raise ValueError(
                f"Selected Office user(s) have no active SMTP VMTAs on the checked server(s). "
                f"They are deployed on: {avail}. Check the matching server(s) to test."
            )
        raise ValueError("Selected Office user(s) have no active SMTP VMTAs on the checked server(s). Click '+ Create Users' to deploy SMTP VMTAs first.")

    cfg = dict(test_config or {})
    # Give Office 365 relays a slightly longer default IMAP poll window (60s) so EOP delivery is caught reliably
    cfg.setdefault("imap_poll_sec", 60)

    matched_users = [u for u in user_rows if int(u["id"]) in used_uids]
    run_row = create_test_run(
        name=f"Office 365 Test (Existing) — {account['name']} ({len(used_uids)} users, {len(used_sids)} srv)",
        scope_type="office",
        scope_filter={
            "office_account_id": account_id,
            "server_ids": sorted(used_sids),
            "domains": sorted({u["domain"] for u in matched_users if u.get("domain")}),
            "user_ids": sorted(used_uids),
        },
        mailbox_ids=mailbox_ids,
        custom_emails=custom_emails,
        explicit_targets=explicit_targets,
        config=cfg,
        created_by=created_by,
        office_account_id=account_id,
    )

    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE office_test_users SET last_test_run_id = %s WHERE id = ANY(%s)",
                (int(run_row["id"]), sorted(used_uids)),
            )

    return {
        "ok": True,
        "account_id": account_id,
        "users_tested": len(used_uids),
        "servers_used": len(used_sids),
        "targets_count": len(explicit_targets),
        "test_run": run_row,
    }


def _strip_pmta_and_prepare_graph_mime(raw_message: str, mailbox: str, rcpt_to: str) -> bytes:
    """Prepare raw RFC822 bytes for Microsoft Graph sendMail MIME (matching mailflow-jm oauth2_smtp_proxy.py)."""
    text = str(raw_message or "").replace("\r\n", "\n")
    if "\n\n" in text:
        head, body = text.split("\n\n", 1)
    else:
        head, body = text, ""

    skip_headers = {"x-virtual-mta", "x-intended-mta", "x-job", "x-envid", "return-path"}
    out_lines: list[str] = []
    skip_cont = False
    has_from = False
    has_to = False
    rcpt_low = str(rcpt_to or "").strip().lower()
    mailbox_clean = str(mailbox or "").strip()

    for ln in head.split("\n"):
        if not ln.strip():
            continue
        if ln[0] in (" ", "\t"):
            if not skip_cont:
                out_lines.append(ln)
            continue
        skip_cont = False
        if ":" in ln:
            hname, hval = ln.split(":", 1)
            hlow = hname.strip().lower()
            if hlow in skip_headers:
                skip_cont = True
                continue
            if hlow == "from" and "@" in mailbox_clean:
                has_from = True
                val = hval.strip()
                # Preserve display name if present, always bind exact mailbox address (same as oauth2_smtp_proxy)
                disp = ""
                if val.startswith('"') and '" <' in val:
                    disp = val[1 : val.find('" <')].replace('\\"', '"')
                elif "<" in val:
                    cand = val.split("<", 1)[0].strip().strip('"')
                    if cand and "@" not in cand:
                        disp = cand
                if disp:
                    disp_esc = disp.replace("\\", "\\\\").replace('"', '\\"')
                    out_lines.append(f'From: "{disp_esc}" <{mailbox_clean}>')
                else:
                    out_lines.append(f"From: <{mailbox_clean}>")
                continue
            if hlow == "to":
                has_to = True
                if rcpt_low and rcpt_low not in hval.lower():
                    out_lines.append(f"To: <{rcpt_to}>")
                else:
                    out_lines.append(ln)
                continue
        out_lines.append(ln)

    if not has_from and "@" in mailbox_clean:
        out_lines.insert(0, f"From: <{mailbox_clean}>")
    if not has_to and rcpt_to:
        out_lines.append(f"To: <{rcpt_to}>")

    clean_rfc = "\r\n".join(out_lines) + "\r\n\r\n" + body.replace("\n", "\r\n")
    return clean_rfc.encode("utf-8", errors="replace")


def _get_cached_app_graph_token(account_id: int) -> tuple[str, dict[str, Any] | None, str]:
    now = time.time()
    account = get_office_account(account_id, include_secrets=True)
    if not account:
        return "", None, f"Office account #{account_id} not found"
    with _GRAPH_APP_TOKEN_LOCK:
        hit = _GRAPH_APP_TOKEN_CACHE.get(int(account_id))
        if hit and hit[0] > now + 60:
            return hit[1], account, ""
    try:
        tok = _account_token(account)
        with _GRAPH_APP_TOKEN_LOCK:
            _GRAPH_APP_TOKEN_CACHE[int(account_id)] = (now + 2400, tok)
        return tok, account, ""
    except Exception as exc:
        return "", account, str(exc)[:260]


def _acquire_graph_user_access_token(tenant_id: str, upn: str, password: str) -> tuple[str, str]:
    """Acquire delegated Microsoft Graph Mail.Send access_token via ROPC (same client/scope as mailflow-jm)."""
    tid = str(tenant_id or "common").strip() or "common"
    email = str(upn or "").strip()
    pwd = str(password or "").strip()
    if not email or not pwd:
        return "", "Missing saved user password"
    ckey = (tid.lower(), email.lower())
    now = time.time()
    with _GRAPH_USER_TOKEN_LOCK:
        hit = _GRAPH_USER_TOKEN_CACHE.get(ckey)
        if hit and hit[0] > now + 60:
            return hit[1], ""
    url = f"https://login.microsoftonline.com/{urllib.parse.quote(tid)}/oauth2/v2.0/token"
    payload = {
        "client_id": OFFICE_GRAPH_PUBLIC_CLIENT_ID,
        "grant_type": "password",
        "username": email,
        "password": pwd,
        "scope": OFFICE_GRAPH_SCOPE,
    }
    try:
        resp = _GRAPH_SESSION.post(url, data=payload, timeout=20)
        body = resp.json() if "json" in (resp.headers.get("content-type") or "").lower() else {}
        if resp.status_code == 200 and body.get("access_token"):
            tok = str(body["access_token"]).strip()
            exp = int(body.get("expires_in") or 3600)
            with _GRAPH_USER_TOKEN_LOCK:
                _GRAPH_USER_TOKEN_CACHE[ckey] = (now + max(180, exp - 120), tok)
            return tok, ""
        desc = str(body.get("error_description") or body.get("error") or resp.text[:220]).strip()
        return "", desc.splitlines()[0][:240]
    except requests.Timeout:
        return "", "Token request timed out"
    except Exception as exc:
        return "", str(exc)[:220]


def _extract_graph_err(resp_text: str, status_code: int) -> str:
    try:
        obj = json.loads(resp_text)
        err = obj.get("error") if isinstance(obj, dict) else None
        if isinstance(err, dict):
            code = str(err.get("code") or "").strip()
            msg = str(err.get("message") or "").strip()
            if code and msg:
                return f"HTTP {status_code} {code}: {msg}"[:300]
            if msg:
                return f"HTTP {status_code}: {msg}"[:300]
    except Exception:
        pass
    clean = " ".join(str(resp_text or "").split())[:260]
    return f"HTTP {status_code}: {clean}" if clean else f"HTTP {status_code}"


def send_office_graph_test_email(
    *,
    account_id: int,
    upn: str,
    rcpt_to: str,
    raw_message: str,
    password: str = "",
) -> dict[str, Any]:
    """Send a raw RFC822 MIME test email via Microsoft Graph API sendMail.

    Matches mailflow-jm's oauth2_smtp_proxy.py pattern:
      1) Primary: Delegated user OAuth2 token (ROPC) -> POST /v1.0/me/sendMail (Content-Type: text/plain, base64 MIME)
      2) Fallback: Tenant App-Only Graph token -> POST /v1.0/users/{upn}/sendMail (Content-Type: text/plain, base64 MIME)
    """
    upn_clean = str(upn or "").strip()
    if "@" not in upn_clean:
        return {"ok": False, "code": "400", "stage": "auth", "response": "Invalid Office 365 sender UPN", "trace": ""}

    # Look up encrypted password from office_test_users if not pre-supplied
    pwd = str(password or "").strip()
    if not pwd and account_id:
        try:
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT password_enc FROM office_test_users
                        WHERE account_id = %s AND LOWER(user_principal_name) = %s AND status = 'active'
                        ORDER BY id DESC LIMIT 1
                        """,
                        (int(account_id), upn_clean.lower()),
                    )
                    r = cur.fetchone()
                    if r and r[0]:
                        pwd = decrypt_app_secret(str(r[0]))
        except Exception:
            pass

    app_tok, account, app_tok_err = _get_cached_app_graph_token(int(account_id))
    tenant_id = str((account or {}).get("tenant_id") or "common").strip() or "common"

    raw_bytes = _strip_pmta_and_prepare_graph_mime(raw_message, upn_clean, rcpt_to)
    encoded_mime = base64.b64encode(raw_bytes)
    trace_lines: list[str] = [
        f"GRAPH SEND sender={upn_clean} rcpt={rcpt_to} mime_bytes={len(raw_bytes)}",
    ]

    ropc_err = ""
    # Attempt 1: Delegated user OAuth2 token (exact mailflow-jm oauth2-graph path)
    if pwd:
        user_tok, ropc_err = _acquire_graph_user_access_token(tenant_id, upn_clean, pwd)
        if user_tok:
            url = "https://graph.microsoft.com/v1.0/me/sendMail"
            trace_lines.append("AUTH: Delegated OAuth2 (ROPC Mail.Send) acquired")
            try:
                resp = _GRAPH_SESSION.post(
                    url,
                    data=encoded_mime,
                    headers={"Authorization": f"Bearer {user_tok}", "Content-Type": "text/plain"},
                    timeout=35,
                )
                if resp.status_code in (200, 202):
                    trace_lines.append(f"POST /v1.0/me/sendMail -> HTTP {resp.status_code} Accepted")
                    return {
                        "ok": True,
                        "code": str(resp.status_code),
                        "stage": "graph_send",
                        "response": f"{resp.status_code} Accepted via Graph API (Delegated OAuth2 /me/sendMail)",
                        "trace": "\n".join(trace_lines),
                    }
                err_txt = _extract_graph_err(resp.text, resp.status_code)
                trace_lines.append(f"POST /v1.0/me/sendMail FAILED: {err_txt}")
                ropc_err = err_txt
                # If 429/5xx, let retry loop handle it directly without confusing auth fallback
                if resp.status_code in (429, 500, 502, 503, 504):
                    return {
                        "ok": False,
                        "code": str(resp.status_code),
                        "stage": "timeout" if resp.status_code == 504 else "graph_send",
                        "response": err_txt,
                        "trace": "\n".join(trace_lines),
                    }
            except requests.Timeout:
                trace_lines.append("POST /v1.0/me/sendMail TIMED OUT")
                return {
                    "ok": False,
                    "code": "421",
                    "stage": "timeout",
                    "response": "Graph API /me/sendMail timed out",
                    "trace": "\n".join(trace_lines),
                }
            except Exception as exc:
                ropc_err = str(exc)[:220]
                trace_lines.append(f"POST /v1.0/me/sendMail EXC: {ropc_err}")
        else:
            trace_lines.append(f"ROPC token skipped/failed: {ropc_err}")
    else:
        trace_lines.append("ROPC skipped: no stored user password, trying App-Only Graph token")

    # Attempt 2: Tenant App-Only Graph token -> /users/{upn}/sendMail
    if app_tok:
        url = f"https://graph.microsoft.com/v1.0/users/{urllib.parse.quote(upn_clean)}/sendMail"
        trace_lines.append("AUTH: Falling back to Tenant App-Only Graph token")
        try:
            resp = _GRAPH_SESSION.post(
                url,
                data=encoded_mime,
                headers={"Authorization": f"Bearer {app_tok}", "Content-Type": "text/plain"},
                timeout=35,
            )
            if resp.status_code in (200, 202):
                note = f" (ROPC note: {ropc_err[:80]})" if ropc_err else ""
                trace_lines.append(f"POST /v1.0/users/{upn_clean}/sendMail -> HTTP {resp.status_code} Accepted")
                return {
                    "ok": True,
                    "code": str(resp.status_code),
                    "stage": "graph_send",
                    "response": f"{resp.status_code} Accepted via Graph API (App-Only /users/sendMail){note}",
                    "trace": "\n".join(trace_lines),
                }
            err_txt = _extract_graph_err(resp.text, resp.status_code)
            trace_lines.append(f"POST /v1.0/users/{upn_clean}/sendMail FAILED: {err_txt}")
            stage = "auth" if resp.status_code in (401, 403) else ("timeout" if resp.status_code == 504 else "graph_send")
            combined_err = f"{err_txt}" + (f" | ROPC: {ropc_err[:120]}" if ropc_err else "")
            return {
                "ok": False,
                "code": str(resp.status_code),
                "stage": stage,
                "response": combined_err[:380],
                "trace": "\n".join(trace_lines),
            }
        except requests.Timeout:
            trace_lines.append(f"POST /v1.0/users/{upn_clean}/sendMail TIMED OUT")
            return {
                "ok": False,
                "code": "421",
                "stage": "timeout",
                "response": "Graph API /users/sendMail timed out",
                "trace": "\n".join(trace_lines),
            }
        except Exception as exc:
            trace_lines.append(f"POST /v1.0/users/{upn_clean}/sendMail EXC: {exc}")
            return {
                "ok": False,
                "code": "500",
                "stage": "graph_send",
                "response": str(exc)[:300],
                "trace": "\n".join(trace_lines),
            }

    final_err = ropc_err or app_tok_err or "Graph API authentication failed"
    return {
        "ok": False,
        "code": "401",
        "stage": "auth",
        "response": final_err[:340],
        "trace": "\n".join(trace_lines),
    }


def test_existing_office_graph_users(
    *,
    account_id: int,
    server_ids: list[int] | None = None,
    domains: list[str] | None = None,
    user_ids: list[int] | None = None,
    mailbox_ids: list[int] | None = None,
    custom_emails: list[str] | None = None,
    test_config: dict[str, Any] | None = None,
    created_by: str = "admin",
) -> dict[str, Any]:
    """Run an Office 365 Graph API (Mail.Send MIME) test routed through selected PowerMTA server(s).

    Strictly sends ONLY from (user, server) pairs where isolated pmtatest-o365-g-* Graph VMTAs
    were already deployed — NEVER silently deploys onto servers where those users were not created.
    """
    assert_office_account_warmed_up(account_id, "run Office Graph API tests")
    account = get_office_account(account_id, include_secrets=False)
    if not account:
        raise ValueError("Office account not found")

    sids = [int(x) for x in (server_ids or []) if str(x).isdigit()]
    if not sids:
        raise ValueError("Select at least one PowerMTA server")
    sid_set = set(sids)
    srv_map = {int(s["id"]): s for s in list_servers(include_secrets=True) if int(s["id"]) in sid_set}
    if not srv_map:
        raise ValueError("No valid PowerMTA servers selected")

    uids = [int(x) for x in (user_ids or []) if str(x).isdigit()]
    dom_set = {str(d).strip().lower() for d in (domains or []) if str(d).strip()}

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if uids:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s AND id = ANY(%s) AND status = 'active' ORDER BY id DESC",
                    (int(account_id), uids),
                )
            elif dom_set:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s AND LOWER(domain) = ANY(%s) AND status = 'active' ORDER BY id DESC",
                    (int(account_id), list(dom_set)),
                )
            else:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s AND status = 'active' ORDER BY id DESC",
                    (int(account_id),),
                )
            user_rows = rows_to_list(cur.fetchall())

    if not user_rows:
        raise ValueError("No existing Office test users found for the selected domain(s). Click '+ Create Users' first.")

    # Auto-bridge SMTP-created users onto Graph API on the same server(s) where they are already deployed
    _ensure_users_transport_on_servers(user_rows, "graph", sid_set, srv_map)

    # NEVER auto-deploy Graph VMTAs onto servers the user did not create them on.
    # Strictly send ONLY from (user, server) pairs where an active Graph VMTA is already deployed.
    explicit_targets: list[dict[str, Any]] = []
    seen_target: set[tuple[int, str]] = set()
    used_sids: set[int] = set()
    used_uids: set[int] = set()
    deployed_graph_names: set[str] = set()
    for u in user_rows:
        upn = str(u.get("user_principal_name") or "").strip()
        if not upn:
            continue
        for d in u.get("deployed_servers") or []:
            if not d.get("active", True) or _deployed_entry_transport(d) != "graph":
                continue
            sid = int(d.get("server_id") or 0)
            vname = str(d.get("vmta_name") or "").strip()
            if not vname:
                continue
            if d.get("server_name"):
                deployed_graph_names.add(str(d["server_name"]))
            if sid not in sid_set:
                continue
            key = (sid, vname)
            if key in seen_target:
                continue
            seen_target.add(key)
            used_sids.add(sid)
            used_uids.add(int(u["id"]))
            srv = srv_map.get(sid) or {}
            explicit_targets.append({
                "server_id": sid,
                "server_name": str(d.get("server_name") or srv.get("name") or ""),
                "server_ip": str(srv.get("main_ip") or ""),
                "vmta_id": None,
                "vmta_name": vname,
                "vmta_type": "oauth2-graph",
                "route_type": "office365-graph-pmta",
                "sending_ip": str(srv.get("main_ip") or ""),
                "rdns": vname,
                "sending_domain": str(u.get("domain") or ""),
                "smtp_user": upn,
                "smtp_host": "graph.microsoft.com (via PMTA)",
            })

    if not explicit_targets:
        if deployed_graph_names:
            avail = ", ".join(sorted(deployed_graph_names))
            raise ValueError(
                f"Selected Office user(s) have no active Graph VMTAs on the checked server(s). "
                f"They are deployed on: {avail}. Check the matching server(s) to test."
            )
        raise ValueError("Selected Office user(s) have no active Graph VMTAs on the checked server(s). Click '+ Create Users' to deploy Graph VMTAs first.")

    cfg = dict(test_config or {})
    cfg["office_account_id"] = int(account_id)
    cfg.setdefault("imap_poll_sec", 60)

    matched_users = [u for u in user_rows if int(u["id"]) in used_uids]
    run_row = create_test_run(
        name=f"Office 365 Graph API Test (PMTA) — {account['name']} ({len(used_uids)} users, {len(used_sids)} srv)",
        scope_type="office_graph",
        scope_filter={
            "office_account_id": int(account_id),
            "server_ids": sorted(used_sids),
            "domains": sorted({u["domain"] for u in matched_users if u.get("domain")}),
            "user_ids": sorted(used_uids),
            "transport": "graph_api_pmta",
        },
        mailbox_ids=mailbox_ids,
        custom_emails=custom_emails,
        explicit_targets=explicit_targets,
        config=cfg,
        created_by=created_by,
        office_account_id=int(account_id),
    )

    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE office_test_users SET last_test_run_id = %s WHERE id = ANY(%s)",
                (int(run_row["id"]), sorted(used_uids)),
            )

    return {
        "ok": True,
        "account_id": int(account_id),
        "users_tested": len(used_uids),
        "servers_used": len(used_sids),
        "targets_count": len(explicit_targets),
        "test_run": run_row,
    }


def _run_office_multi_test(
    *,
    transport: str,
    account_ids: list[int] | None = None,
    server_ids: list[int],
    domains: list[str] | None = None,
    user_ids: list[int] | None = None,
    mailbox_ids: list[int] | None = None,
    custom_emails: list[str] | None = None,
    test_config: dict[str, Any] | None = None,
    created_by: str = "admin",
) -> dict[str, Any]:
    """Run one unified PMTA + IMAP test across 1 or multiple Office 365 accounts simultaneously."""
    is_graph = str(transport or "").strip().lower() in ("graph", "office_graph", "oauth2-graph")
    sids = [int(x) for x in (server_ids or []) if str(x).isdigit()]
    if not sids:
        raise ValueError("Select at least one PowerMTA server")
    sid_set = set(sids)
    srv_map = {int(s["id"]): s for s in list_servers(include_secrets=True) if int(s["id"]) in sid_set}
    if not srv_map:
        raise ValueError("No valid PowerMTA servers selected")

    aids = sorted({int(x) for x in (account_ids or []) if str(x).isdigit() and int(x) > 0})
    uids = sorted({int(x) for x in (user_ids or []) if str(x).isdigit() and int(x) > 0})
    dom_set = {str(d).strip().lower() for d in (domains or []) if str(d).strip()}

    all_accts = {int(a["id"]): a for a in list_office_accounts(include_secrets=False) if a.get("id")}

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            clauses = ["status = 'active'"]
            params: list[Any] = []
            if aids:
                clauses.append("account_id = ANY(%s)")
                params.append(aids)
            if uids:
                clauses.append("id = ANY(%s)")
                params.append(uids)
            elif dom_set:
                clauses.append("LOWER(domain) = ANY(%s)")
                params.append(list(dom_set))
            cur.execute(
                f"SELECT * FROM office_test_users WHERE {' AND '.join(clauses)} ORDER BY account_id ASC, id DESC",
                params,
            )
            user_rows = rows_to_list(cur.fetchall())

    if not user_rows:
        raise ValueError("No active Office test users found for the selected account(s) / domain(s).")

    # STRICT WARMED-UP & PAUSED GUARD BEFORE ANY VMTA DEPLOY OR TEST RUN
    from app.discovery import assert_office_account_not_paused
    candidate_aids = sorted({int(a) for a in aids} | {int(u.get("account_id") or 0) for u in user_rows if int(u.get("account_id") or 0) > 0})
    for aid in candidate_aids:
        assert_office_account_not_paused(aid, "run Office tests")
        assert_office_account_warmed_up(aid, "run Office tests or sends")

    want_tr = "graph" if is_graph else "smtp"
    # Auto-bridge existing SMTP <-> Graph users on their already-deployed checked server(s)
    _ensure_users_transport_on_servers(user_rows, want_tr, sid_set, srv_map)

    explicit_targets: list[dict[str, Any]] = []
    seen_target: set[tuple[int, str]] = set()
    used_sids: set[int] = set()
    used_uids: set[int] = set()
    used_aids: set[int] = set()
    deployed_other_srvs: set[str] = set()
    account_names: dict[str, str] = {}
    user_to_account: dict[str, dict[str, Any]] = {}
    domain_to_account: dict[str, dict[str, Any]] = {}

    for u in user_rows:
        aid = int(u.get("account_id") or 0)
        aname = str(u.get("account_name") or (all_accts.get(aid) or {}).get("name") or f"Account #{aid}").strip()
        upn = str(u.get("user_principal_name") or "").strip()
        dom = str(u.get("domain") or "").strip().lower()
        if not upn:
            continue
        for d in (u.get("deployed_servers") or []):
            if not d.get("active", True) or _deployed_entry_transport(d) != want_tr:
                continue
            sid = int(d.get("server_id") or 0)
            vname = str(d.get("vmta_name") or "").strip()
            if not vname:
                continue
            if d.get("server_name"):
                deployed_other_srvs.add(str(d["server_name"]))
            if sid not in sid_set:
                continue
            key = (sid, vname)
            if key in seen_target:
                continue
            seen_target.add(key)
            used_sids.add(sid)
            used_uids.add(int(u["id"]))
            if aid > 0:
                used_aids.add(aid)
                account_names[str(aid)] = aname
                user_to_account[upn.lower()] = {"id": aid, "name": aname}
                if dom:
                    domain_to_account[dom] = {"id": aid, "name": aname}
            srv = srv_map.get(sid) or {}
            explicit_targets.append({
                "server_id": sid,
                "server_name": str(d.get("server_name") or srv.get("name") or ""),
                "server_ip": str(srv.get("main_ip") or ""),
                "vmta_id": None,
                "vmta_name": vname,
                "vmta_type": "oauth2-graph" if is_graph else "office",
                "route_type": "office365-graph-pmta" if is_graph else "office365-smtp-test",
                "sending_ip": str(srv.get("main_ip") or ""),
                "rdns": vname,
                "sending_domain": dom,
                "smtp_user": upn,
                "smtp_host": "graph.microsoft.com (via PMTA)" if is_graph else "smtp.office365.com",
            })

    if not explicit_targets:
        kind_lbl = "Graph" if is_graph else "SMTP"
        if deployed_other_srvs:
            avail = ", ".join(sorted(deployed_other_srvs))
            raise ValueError(
                f"Selected Office user(s) have no active {kind_lbl} VMTAs on the checked server(s). "
                f"They are deployed on: {avail}. Tick the matching server(s) to test."
            )
        raise ValueError(f"Selected Office user(s) have no active {kind_lbl} VMTAs on the checked server(s). Click '+ Create Users' first.")

    # Verify none of the involved Office accounts are paused
    from app.discovery import assert_office_account_not_paused
    for aid in sorted(used_aids):
        assert_office_account_not_paused(aid, "run multi-account Office tests")

    ordered_names = [account_names[str(a)] for a in sorted(used_aids) if str(a) in account_names]
    if len(ordered_names) <= 3:
        acct_label = " + ".join(ordered_names) or "Office 365"
    else:
        acct_label = f"{' + '.join(ordered_names[:2])} +{len(ordered_names) - 2} more"

    single_aid = sorted(used_aids)[0] if len(used_aids) == 1 else None
    cfg = dict(test_config or {})
    if single_aid:
        cfg["office_account_id"] = single_aid
    cfg["office_account_ids"] = sorted(used_aids)
    cfg.setdefault("imap_poll_sec", 60)

    matched_users = [u for u in user_rows if int(u["id"]) in used_uids]
    title_prefix = "Office 365 Graph API Test (PMTA)" if is_graph else "Office 365 SMTP Test"
    scope_filter: dict[str, Any] = {
        "office_account_id": single_aid,
        "office_account_ids": sorted(used_aids),
        "account_names": account_names,
        "user_to_account": user_to_account,
        "domain_to_account": domain_to_account,
        "server_ids": sorted(used_sids),
        "domains": sorted({str(u.get("domain") or "").lower() for u in matched_users if u.get("domain")}),
        "user_ids": sorted(used_uids),
    }
    if is_graph:
        scope_filter["transport"] = "graph_api_pmta"

    run_row = create_test_run(
        name=f"{title_prefix} — {acct_label} ({len(used_uids)} users, {len(used_sids)} srv)",
        scope_type="office_graph" if is_graph else "office",
        scope_filter=scope_filter,
        mailbox_ids=mailbox_ids,
        custom_emails=custom_emails,
        explicit_targets=explicit_targets,
        config=cfg,
        created_by=created_by,
        office_account_id=single_aid,
    )

    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE office_test_users SET last_test_run_id = %s WHERE id = ANY(%s)",
                (int(run_row["id"]), sorted(used_uids)),
            )

    return {
        "ok": True,
        "account_ids": sorted(used_aids),
        "account_names": ordered_names,
        "accounts_used": len(used_aids),
        "users_tested": len(used_uids),
        "servers_used": len(used_sids),
        "targets_count": len(explicit_targets),
        "test_run": run_row,
    }


def test_existing_office_multi_graph_users(
    *,
    account_ids: list[int] | None = None,
    server_ids: list[int],
    domains: list[str] | None = None,
    user_ids: list[int] | None = None,
    mailbox_ids: list[int] | None = None,
    custom_emails: list[str] | None = None,
    test_config: dict[str, Any] | None = None,
    created_by: str = "admin",
) -> dict[str, Any]:
    return _run_office_multi_test(
        transport="graph",
        account_ids=account_ids,
        server_ids=server_ids,
        domains=domains,
        user_ids=user_ids,
        mailbox_ids=mailbox_ids,
        custom_emails=custom_emails,
        test_config=test_config,
        created_by=created_by,
    )


def test_existing_office_multi_users(
    *,
    account_ids: list[int] | None = None,
    server_ids: list[int],
    domains: list[str] | None = None,
    user_ids: list[int] | None = None,
    mailbox_ids: list[int] | None = None,
    custom_emails: list[str] | None = None,
    test_config: dict[str, Any] | None = None,
    created_by: str = "admin",
) -> dict[str, Any]:
    return _run_office_multi_test(
        transport="smtp",
        account_ids=account_ids,
        server_ids=server_ids,
        domains=domains,
        user_ids=user_ids,
        mailbox_ids=mailbox_ids,
        custom_emails=custom_emails,
        test_config=test_config,
        created_by=created_by,
    )


def list_created_office_test_users(
    account_id: int | None = None,
    limit: int = 5000,
    *,
    exclude_paused: bool = True,
) -> list[dict[str, Any]]:
    paused_ids: set[int] = set()
    if exclude_paused:
        from app.discovery import get_paused_office_sets
        paused_ids, _, _, _ = get_paused_office_sets()
        if account_id and int(account_id) in paused_ids:
            return []
    where = "WHERE u.account_id = %s AND u.status = 'active'" if account_id else "WHERE u.status = 'active'"
    params = (int(account_id), int(limit)) if account_id else (int(limit),)
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT u.id, u.account_id, u.account_name, u.domain, u.graph_user_id,
                       u.user_principal_name, u.display_name, u.sku_name,
                       u.deployed_servers, u.last_test_run_id, u.status, u.created_at,
                       latest.status AS latest_status,
                       latest.smtp_code AS latest_smtp_code,
                       latest.dsn_raw AS latest_dsn
                FROM office_test_users u
                LEFT JOIN LATERAL (
                    SELECT ti.status, ti.smtp_code, ti.dsn_raw
                    FROM test_items ti
                    WHERE ti.smtp_user = u.user_principal_name
                    ORDER BY ti.id DESC
                    LIMIT 1
                ) latest ON TRUE
                {where}
                ORDER BY u.id DESC
                LIMIT %s
                """,
                params,
            )
            rows = rows_to_list(cur.fetchall())
    if exclude_paused and paused_ids:
        rows = [r for r in rows if int(r.get("account_id") or 0) not in paused_ids]
    return rows


def cleanup_office_test_vmtas(
    account_id: int | None = None,
    server_ids: list[int] | None = None,
    *,
    account_ids: list[int] | None = None,
    delete_users: bool = False,
) -> dict[str, Any]:
    """Remove isolated pmtatest-o365-*.conf VMTAs (in parallel) across 1 or multiple accounts and optionally delete Office 365 users & DB rows."""
    from app.discovery import assert_office_account_not_paused, get_paused_office_sets

    target_aids = sorted({
        int(x) for x in ([account_id] if account_id else []) + list(account_ids or [])
        if str(x or "").isdigit() and int(x) > 0
    })
    for _aid in target_aids:
        assert_office_account_not_paused(
            _aid,
            "clean up VMTAs or delete users in PMTA Pulse (use Main App -> Office Users List instead)",
        )
    _paused_ids, _, _, _ = get_paused_office_sets()
    if server_ids:
        servers = [s for sid in server_ids if (s := get_server(int(sid), include_secrets=True))]
    else:
        servers = list_servers(include_secrets=True)

    # Collect user rows (both active and previously cleaned) for PMTA + optional Graph + DB deletion
    user_rows: list[dict[str, Any]] = []
    conf_by_srv: dict[int, set[str]] = {}
    match_emails: set[str] = set()
    match_domains: set[str] = set()
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if target_aids:
                cur.execute("SELECT * FROM office_test_users WHERE account_id = ANY(%s)", (target_aids,))
            else:
                cur.execute("SELECT * FROM office_test_users")
            user_rows = rows_to_list(cur.fetchall())
            if _paused_ids:
                user_rows = [r for r in user_rows if int(r.get("account_id") or 0) not in _paused_ids]
            if target_aids:
                for row in user_rows:
                    upn = str(row.get("user_principal_name") or "").strip().lower()
                    if "@" in upn:
                        match_emails.add(upn)
                        match_domains.add(upn.split("@", 1)[1].strip().lower())
                    dom = str(row.get("domain") or "").strip().lower()
                    if dom:
                        match_domains.add(dom)
                    for d in row.get("deployed_servers") or []:
                        sid = int(d.get("server_id") or 0)
                        cf = str(d.get("conf_file") or "").strip()
                        if sid and cf:
                            conf_by_srv.setdefault(sid, set()).add(cf)
                try:
                    cur.execute("SELECT selected_domains FROM office_warmup_bookmarks WHERE account_id = ANY(%s)", (target_aids,))
                    for bm in cur.fetchall() or []:
                        if bm and bm.get("selected_domains"):
                            for dom in (bm.get("selected_domains") or []):
                                ds = str(dom or "").strip().lower()
                                if ds:
                                    match_domains.add(ds)
                except Exception:
                    pass

    for taid in target_aids:
        try:
            acc_obj = get_office_account(int(taid), include_secrets=True)
            if acc_obj:
                tok = _account_token(acc_obj)
                dom_resp = _graph_req(tok, "/domains?$select=id,isVerified")
                for d_item in (dom_resp.get("value") or []):
                    did = str(d_item.get("id") or "").strip().lower()
                    if did and not did.endswith(".onmicrosoft.com"):
                        match_domains.add(did)
        except Exception:
            pass

    def _run_pmta() -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        jobs = []
        for srv in servers:
            sid = int(srv["id"])
            if target_aids:
                files = sorted(conf_by_srv.get(sid) or set())
                if not files and not match_emails and not match_domains:
                    continue
                jobs.append((sid, srv, files, sorted(match_emails), sorted(match_domains)))
            else:
                jobs.append((sid, srv, None, None, None))
        if not jobs:
            return out
        with ThreadPoolExecutor(max_workers=min(8, len(jobs))) as pool:
            fmap = {
                pool.submit(
                    cleanup_office_test_vmtas_on_server,
                    srv,
                    files,
                    match_emails=em_list,
                    match_domains=dom_list,
                ): (sid, srv)
                for sid, srv, files, em_list, dom_list in jobs
            }
            for fut in as_completed(fmap):
                sid, srv = fmap[fut]
                r = fut.result()
                out.append({"server_id": sid, "server_name": srv.get("name"), **r})
        return out

    def _run_graph_del() -> tuple[int, list[str]]:
        if not delete_users or not user_rows:
            return 0, []
        del_cnt = 0
        errs: list[str] = []
        by_acc: dict[int, list[dict[str, Any]]] = {}
        for r in user_rows:
            by_acc.setdefault(int(r["account_id"]), []).append(r)
        for aid, acc_rows in by_acc.items():
            account = get_office_account(aid, include_secrets=True)
            if not account:
                continue
            try:
                token = _account_token(account)
            except GraphError as exc:
                errs.append(f"{account.get('name')}: {exc}")
                continue

            def _del_u(u: dict[str, Any]) -> tuple[bool, str]:
                target_id = str(u.get("graph_user_id") or "").strip() or str(u.get("user_principal_name") or "").strip()
                if not target_id:
                    return True, ""
                try:
                    _graph_req(token, f"/users/{urllib.parse.quote(target_id)}", method="DELETE")
                    return True, ""
                except GraphError as exc:
                    msg = str(exc)
                    if "HTTP 404" in msg or "does not exist" in msg.lower():
                        return True, ""
                    return False, f"{u.get('user_principal_name')}: {msg}"

            with ThreadPoolExecutor(max_workers=min(16, max(1, len(acc_rows)))) as pool:
                for fut in as_completed([pool.submit(_del_u, u) for u in acc_rows]):
                    ok_d, em = fut.result()
                    if ok_d:
                        del_cnt += 1
                    elif em:
                        errs.append(em)
        return del_cnt, errs

    with ThreadPoolExecutor(max_workers=2) as top:
        f1 = top.submit(_run_pmta)
        f2 = top.submit(_run_graph_del)
        results = f1.result()
        deleted_office, office_errors = f2.result()

    pmta_errors = [
        f"{r.get('server_name') or r.get('server_id')}: {r.get('message') or 'cleanup failed'}"
        for r in results
        if not r.get("ok")
    ]
    failed_sids = {int(r.get("server_id") or 0) for r in results if not r.get("ok")}
    removed_vmtas_total = sum(int(r.get("removed") or 0) for r in results)

    deleted_db = 0
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            if not failed_sids:
                if delete_users:
                    if target_aids:
                        cur.execute("DELETE FROM office_test_users WHERE account_id = ANY(%s)", (target_aids,))
                    else:
                        cur.execute("DELETE FROM office_test_users")
                    deleted_db = cur.rowcount or 0
                else:
                    if target_aids:
                        cur.execute(
                            "UPDATE office_test_users SET deployed_servers = '[]'::jsonb, status = 'cleaned' WHERE account_id = ANY(%s)",
                            (target_aids,),
                        )
                    else:
                        cur.execute("UPDATE office_test_users SET deployed_servers = '[]'::jsonb, status = 'cleaned'")
            else:
                # Only remove/clean DB rows whose deployed servers all succeeded; keep failed ones visible for retry
                ok_ids = []
                for row in user_rows:
                    row_sids = {int(d.get("server_id") or 0) for d in (row.get("deployed_servers") or []) if d.get("server_id")}
                    if not (row_sids & failed_sids):
                        ok_ids.append(int(row["id"]))
                if ok_ids:
                    if delete_users:
                        cur.execute("DELETE FROM office_test_users WHERE id = ANY(%s)", (ok_ids,))
                        deleted_db = cur.rowcount or 0
                    else:
                        cur.execute(
                            "UPDATE office_test_users SET deployed_servers = '[]'::jsonb, status = 'cleaned' WHERE id = ANY(%s)",
                            (ok_ids,),
                        )
    return {
        "ok": len(pmta_errors) == 0,
        "results": results,
        "removed_vmtas": removed_vmtas_total,
        "pmta_errors": pmta_errors,
        "deleted_db": deleted_db,
        "deleted_office": deleted_office,
        "office_errors": office_errors,
        "error": "; ".join(pmta_errors)[:300] if pmta_errors else "",
    }


# ---------------------------------------------------------------------------
# Office Account & Domain Health Checker (Graph + Cloudflare DoH)
# ---------------------------------------------------------------------------

def _doh_query(name: str, rtype: str) -> dict[str, Any]:
    url = "https://cloudflare-dns.com/dns-query?" + urllib.parse.urlencode({"name": name, "type": rtype})
    req = urllib.request.Request(url, headers={"Accept": "application/dns-json"})
    with urllib.request.urlopen(req, timeout=6) as resp:
        return json.loads(resp.read().decode("utf-8", "replace") or "{}")


def _check_domain_dns_health(domain: str) -> dict[str, Any]:
    dom = str(domain or "").strip().lower().rstrip(".")
    mx_ok = False
    spf_ok = False
    dmarc_ok = False
    dkim_ok = False
    mx_records: list[str] = []

    try:
        mx_data = _doh_query(dom, "MX")
        for ans in mx_data.get("Answer") or []:
            val = str(ans.get("data") or "").lower()
            mx_records.append(val)
            if "mail.protection.outlook.com" in val or "mx.microsoft" in val:
                mx_ok = True
    except Exception:
        pass

    try:
        txt_data = _doh_query(dom, "TXT")
        for ans in txt_data.get("Answer") or []:
            val = str(ans.get("data") or "").lower()
            if "v=spf1" in val and "spf.protection.outlook.com" in val:
                spf_ok = True
    except Exception:
        pass

    try:
        dmarc_data = _doh_query(f"_dmarc.{dom}", "TXT")
        for ans in dmarc_data.get("Answer") or []:
            val = str(ans.get("data") or "").lower()
            if "v=dmarc1" in val:
                dmarc_ok = True
    except Exception:
        pass

    try:
        for sel in ("selector1", "selector2"):
            dk_data = _doh_query(f"{sel}._domainkey.{dom}", "CNAME")
            if int(dk_data.get("Status", 3)) == 0 and dk_data.get("Answer"):
                dkim_ok = True
                break
    except Exception:
        pass

    dns_score = sum([mx_ok, spf_ok, dmarc_ok, dkim_ok])
    return {
        "domain": dom,
        "mx_ok": mx_ok,
        "spf_ok": spf_ok,
        "dmarc_ok": dmarc_ok,
        "dkim_ok": dkim_ok,
        "mx_records": mx_records[:3],
        "dns_score": dns_score,
        "dns_status": "healthy" if (mx_ok and spf_ok) else ("incomplete" if (mx_ok or spf_ok or dkim_ok) else "missing_mail_dns"),
    }


def run_office_health_check(account_id: int) -> dict[str, Any]:
    """Audit Microsoft Graph auth, licenses, verified domains, DNS mail readiness, and recent test success."""
    account = get_office_account(account_id, include_secrets=True)
    if not account:
        raise ValueError("Office account not found")

    issues: list[str] = []
    graph_ok = False
    org_name = str(account.get("org_name") or "")
    users_total = int(account.get("users_count") or 0)
    licenses_total = int(account.get("licenses_total") or 0)
    licenses_used = int(account.get("licenses_used") or 0)
    graph_domains: list[dict[str, Any]] = []

    try:
        token = _account_token(account)
        graph_ok = True
        try:
            org = _graph_req(token, "/organization?$select=displayName,verifiedDomains")
            vals = org.get("value") or []
            if vals:
                org_name = str(vals[0].get("displayName") or org_name)
        except GraphError as exc:
            issues.append(f"Organization query failed: {exc}")

        try:
            skus = _graph_all(token, "/subscribedSkus", max_pages=3)
            licenses_total = sum(int((s.get("prepaidUnits") or {}).get("enabled") or 0) for s in skus)
            licenses_used = sum(int(s.get("consumedUnits") or 0) for s in skus)
        except GraphError as exc:
            issues.append(f"License SKU query failed: {exc}")

        try:
            graph_domains = _graph_all(token, "/domains?$select=id,isVerified,isDefault,supportedServices", max_pages=5)
        except GraphError as exc:
            issues.append(f"Domains query failed: {exc}")
    except GraphError as exc:
        issues.append(f"Microsoft Graph authentication failed: {exc}")

    # Fallback to mailflow_jm DB domains if Graph failed
    if not graph_domains:
        db_doms = list_office_domains(account_id)
        graph_domains = [
            {
                "id": d["domain"],
                "isVerified": bool(d["is_verified"]),
                "isDefault": bool(d["is_default"]),
                "supportedServices": ["Email"] if d["is_verified"] else [],
            }
            for d in db_doms
        ]

    verified_list = [d for d in graph_domains if d.get("isVerified")]
    pending_count = len(graph_domains) - len(verified_list)
    non_onms = [d for d in verified_list if not str(d.get("id") or "").lower().endswith(".onmicrosoft.com")]

    # Parallel DNS audit (cap at 50 custom domains per check to stay fast)
    domain_details: list[dict[str, Any]] = []
    domains_to_audit = non_onms[:50]
    if domains_to_audit:
        with ThreadPoolExecutor(max_workers=min(10, len(domains_to_audit))) as pool:
            futs = {pool.submit(_check_domain_dns_health, str(d.get("id") or "")): d for d in domains_to_audit}
            for fut in as_completed(futs):
                d = futs[fut]
                dns = fut.result()
                services = d.get("supportedServices") or []
                dns["verified"] = True
                dns["email_service_enabled"] = "Email" in services
                domain_details.append(dns)
    domain_details.sort(key=lambda x: (x["dns_status"] != "healthy", x["domain"]))

    domains_healthy = sum(1 for d in domain_details if d["dns_status"] == "healthy")
    domains_incomplete = len(domain_details) - domains_healthy
    licenses_avail = max(0, licenses_total - licenses_used)

    # Count active Office SMTP VMTAs on PowerMTA for this account
    all_smtp = list_vmtas(vmta_type="smtp", limit=5000)
    tag = f"office:{account_id}"
    smtp_vmtas_active = sum(1 for v in all_smtp if str(v.get("oauth_client_id") or "").lower() == tag)

    # Recent test success rate for this account's domains / runs
    recent_rate = None
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT COUNT(*) AS total,
                       COUNT(*) FILTER (WHERE ti.status IN ('delivered_inbox','delivered_spam','delivered_unknown','smtp_accepted')) AS ok_cnt
                FROM test_items ti
                JOIN test_runs tr ON tr.id = ti.run_id
                WHERE tr.office_account_id = %s
                  AND ti.created_at >= NOW() - INTERVAL '14 days'
                """,
                (int(account_id),),
            )
            r = cur.fetchone()
            if r and int(r[0] or 0) > 0:
                recent_rate = round((int(r[1] or 0) / int(r[0])) * 100.0, 2)

    if not graph_ok:
        overall = "critical"
    elif licenses_avail <= 0:
        issues.append("No available Exchange/M365 licenses remaining")
        overall = "degraded"
    elif domains_to_audit and domains_healthy == 0:
        issues.append("None of the audited custom domains have healthy Exchange MX + SPF records")
        overall = "degraded"
    elif pending_count > 0 or domains_incomplete > 0:
        if domains_incomplete > 0:
            issues.append(f"{domains_incomplete} domain(s) missing MX, SPF, DKIM, or DMARC records")
        if pending_count > 0:
            issues.append(f"{pending_count} domain(s) still unverified in Microsoft 365")
        overall = "healthy" if domains_healthy >= domains_incomplete else "degraded"
    else:
        overall = "healthy"

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO office_health_checks (
                    account_id, account_name, overall_status, graph_ok, org_name,
                    users_total, domains_total, domains_healthy, domains_incomplete,
                    domains_pending, licenses_total, licenses_used, licenses_available,
                    smtp_vmtas_active, recent_test_success_rate,
                    domain_details_json, issues_json
                ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                RETURNING *
                """,
                (
                    int(account_id),
                    str(account.get("name") or ""),
                    overall,
                    graph_ok,
                    org_name[:255],
                    users_total,
                    len(graph_domains),
                    domains_healthy,
                    domains_incomplete,
                    pending_count,
                    licenses_total,
                    licenses_used,
                    licenses_avail,
                    smtp_vmtas_active,
                    recent_rate,
                    psycopg2.extras.Json(domain_details),
                    psycopg2.extras.Json(issues),
                ),
            )
            return row_to_dict(cur.fetchone())


# ---------------------------------------------------------------------------
# Office Account Warmup Bookmarks, Uploaded Warmup Lists & Day-by-Day Runner
# ---------------------------------------------------------------------------

def create_warmup_list(name: str, raw_emails: str, description: str = "") -> dict[str, Any]:
    tokens = re.split(r"[\r\n,;\s]+", raw_emails or "")
    cleaned: list[str] = []
    seen: set[str] = set()
    for t in tokens:
        em = t.strip().strip('"').strip("'").lower()
        if "@" in em and "." in em.split("@", 1)[1] and em not in seen and len(em) <= 255:
            seen.add(em)
            cleaned.append(em)
    if not cleaned:
        raise ValueError("No valid email addresses found in the uploaded warmup list.")

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO office_warmup_lists (name, description, email_count)
                VALUES (%s, %s, %s)
                RETURNING *
                """,
                (name.strip()[:255], description.strip()[:1000], len(cleaned)),
            )
            lst = row_to_dict(cur.fetchone())
            psycopg2.extras.execute_values(
                cur,
                """
                INSERT INTO office_warmup_list_emails (list_id, email, provider)
                VALUES %s
                ON CONFLICT (list_id, email) DO NOTHING
                """,
                [(lst["id"], em, infer_provider_from_email(em)) for em in cleaned],
                page_size=500,
            )
            return lst


def upsert_warmup_bookmark(account_id: int, data: dict[str, Any]) -> dict[str, Any]:
    account = get_office_account(account_id)
    if not account:
        raise ValueError("Office account not found")
    server_ids = [int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()]
    selected_domains = [str(d).strip().lower() for d in (data.get("selected_domains_json") or []) if str(d).strip()]
    custom_sched = []
    for v in (data.get("custom_schedule_json") or []):
        try:
            n = int(v)
            if n > 0:
                custom_sched.append(min(n, 1000))
        except (TypeError, ValueError):
            continue

    ramp_mode = str(data.get("ramp_mode") or "linear").lower()
    if ramp_mode not in ("linear", "duplicate", "percent", "manual", "custom"):
        ramp_mode = "linear"

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO office_warmup_bookmarks (
                    account_id, account_name, primary_domain, status,
                    target_days, daily_start_volume, daily_increment, daily_max_volume,
                    ramp_mode, daily_growth_pct, custom_schedule_json,
                    delay_seconds, max_per_user_per_day, bounce_pause_pct,
                    users_per_domain, distribute_mode, selected_domains_json, auto_create_users,
                    server_ids, warmup_list_id, auto_daily,
                    from_name, from_email, header_format, body_mode,
                    subject_template, body_template, notes, updated_at
                ) VALUES (
                    %s,%s,%s,%s,
                    %s,%s,%s,%s,
                    %s,%s,%s,
                    %s,%s,%s,
                    %s,%s,%s,%s,
                    %s,%s,%s,
                    %s,%s,%s,%s,
                    %s,%s,%s,NOW()
                )
                ON CONFLICT (account_id) DO UPDATE SET
                    account_name = EXCLUDED.account_name,
                    primary_domain = EXCLUDED.primary_domain,
                    status = EXCLUDED.status,
                    target_days = EXCLUDED.target_days,
                    daily_start_volume = EXCLUDED.daily_start_volume,
                    daily_increment = EXCLUDED.daily_increment,
                    daily_max_volume = EXCLUDED.daily_max_volume,
                    ramp_mode = EXCLUDED.ramp_mode,
                    daily_growth_pct = EXCLUDED.daily_growth_pct,
                    custom_schedule_json = EXCLUDED.custom_schedule_json,
                    delay_seconds = EXCLUDED.delay_seconds,
                    max_per_user_per_day = EXCLUDED.max_per_user_per_day,
                    bounce_pause_pct = EXCLUDED.bounce_pause_pct,
                    users_per_domain = EXCLUDED.users_per_domain,
                    distribute_mode = EXCLUDED.distribute_mode,
                    selected_domains_json = EXCLUDED.selected_domains_json,
                    auto_create_users = EXCLUDED.auto_create_users,
                    server_ids = EXCLUDED.server_ids,
                    warmup_list_id = EXCLUDED.warmup_list_id,
                    auto_daily = EXCLUDED.auto_daily,
                    from_name = EXCLUDED.from_name,
                    from_email = EXCLUDED.from_email,
                    header_format = EXCLUDED.header_format,
                    body_mode = EXCLUDED.body_mode,
                    subject_template = EXCLUDED.subject_template,
                    body_template = EXCLUDED.body_template,
                    notes = EXCLUDED.notes,
                    updated_at = NOW()
                RETURNING *
                """,
                (
                    int(account_id),
                    str(account.get("name") or ""),
                    str(account.get("primary_domain") or ""),
                    str(data.get("status") or "active"),
                    max(1, min(int(data.get("target_days") or 30), 180)),
                    max(1, min(int(data.get("daily_start_volume") or 5), 500)),
                    max(0, min(int(data.get("daily_increment") or 5), 200)),
                    max(1, min(int(data.get("daily_max_volume") or 50), 1000)),
                    ramp_mode,
                    max(1, min(int(data.get("daily_growth_pct") or 25), 200)),
                    psycopg2.extras.Json(custom_sched),
                    max(0.1, min(float(data.get("delay_seconds") or 1.5), 120.0)),
                    max(1, min(int(data.get("max_per_user_per_day") or 25), 500)),
                    max(1.0, min(float(data.get("bounce_pause_pct") or 20.0), 100.0)),
                    max(1, min(int(data.get("users_per_domain") or 1), 10)),
                    str(data.get("distribute_mode") or "replicate"),
                    psycopg2.extras.Json(selected_domains),
                    bool(data.get("auto_create_users", True)),
                    psycopg2.extras.Json(server_ids),
                    int(data["warmup_list_id"]) if data.get("warmup_list_id") else None,
                    bool(data.get("auto_daily", False)),
                    str(data.get("from_name") or "")[:200],
                    str(data.get("from_email") or "")[:255],
                    str(data.get("header_format") or "")[:6000],
                    str(data.get("body_mode") or "text")[:30],
                    str(data.get("subject_template") or "Quick update __Random_uniq[4,4,n]")[:500],
                    str(data.get("body_template") or "Hello,\n\nSharing a quick daily check-in note.\n\nBest regards,")[:12000],
                    str(data.get("notes") or "")[:2000],
                ),
            )
            return row_to_dict(cur.fetchone())


def compute_warmup_day_volume(bm: dict[str, Any], day_num: int) -> int:
    """Compute target volume for warmup day `day_num` (1-based) using Linear (+), Duplicate (x2), Percent, or Manual."""
    d = max(1, int(day_num))
    mode = str(bm.get("ramp_mode") or "linear").lower()
    start = max(1, int(bm.get("daily_start_volume") or 5))
    inc = max(0, int(bm.get("daily_increment") or 5))
    cap = max(1, int(bm.get("daily_max_volume") or 50))
    pct = max(1, int(bm.get("daily_growth_pct") or 25))
    custom = bm.get("custom_schedule_json") or []

    if mode in ("manual", "custom") and custom:
        idx = min(d - 1, len(custom) - 1)
        try:
            vol = int(custom[idx])
        except (TypeError, ValueError):
            vol = start
    elif mode == "manual":
        vol = start
    elif mode == "duplicate":
        # Double every day: Day 1 = start, Day 2 = start*2, Day 3 = start*4, ... capped at daily_max_volume
        vol = start * (2 ** min(d - 1, 12))
    elif mode == "percent":
        vol = int(round(start * ((1.0 + pct / 100.0) ** (d - 1))))
    else:
        vol = start + (d - 1) * inc

    return max(1, min(vol, cap, 1000))


def send_warmup_inbox_test(
    account_id: int,
    test_emails: list[str],
    *,
    server_ids: list[int] | None = None,
    from_name: str = "",
    from_email: str = "",
    header_format: str = "",
    subject_template: str = "",
    body_mode: str = "text",
    body_template: str = "",
) -> dict[str, Any]:
    """Send a live pre-warmup inbox test email using the account's warmup SMTP user(s) and return exact PMTA DSN."""
    cleaned_emails = [str(e).strip().lower() for e in (test_emails or []) if "@" in str(e)]
    if not cleaned_emails:
        raise ValueError("Enter a valid test email address first.")

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_warmup_bookmarks WHERE account_id = %s", (int(account_id),))
            bm = row_to_dict(cur.fetchone())

    sids = [int(x) for x in (server_ids or (bm.get("server_ids") if bm else []) or []) if str(x).isdigit()]
    senders = _collect_account_warmup_senders(int(account_id), sids)
    if not senders and bm:
        provision_warmup_smtp_users(int(bm["id"]))
        senders = _collect_account_warmup_senders(int(account_id), sids)
    if not senders:
        raise ValueError(
            "No warmup SMTP users deployed yet for this account. Save the account to warmup or click 'Create SMTP Users & Deploy' first."
        )

    server_map = {int(s["id"]): s for s in list_servers(include_secrets=True)}
    job_id = f"wmtest_{account_id}_{int(time.time())}"
    sent_rows = []
    used_servers: set[int] = set()

    # Send 1 test email per unique server (up to 3 senders) to each test email
    picked_senders: list[dict[str, Any]] = []
    seen_sids: set[int] = set()
    for s in senders:
        if s["server_id"] not in seen_sids:
            seen_sids.add(s["server_id"])
            picked_senders.append(s)
    if not picked_senders:
        picked_senders = senders[:1]

    idx = 0
    for sender in picked_senders[:3]:
        srv = server_map.get(int(sender["server_id"]))
        if not srv:
            continue
        for rcpt in cleaned_emails[:3]:
            idx += 1
            uid = f"WMT-{account_id}-{idx}"
            env_id = f"wmtenv_{account_id}_{int(time.time())}_{idx}"
            item_stub = {
                "test_uid": uid,
                "run_id": 0,
                "server_name": srv.get("name", ""),
                "sending_ip": sender.get("sending_ip") or srv.get("main_ip", ""),
                "vmta_name": sender["vmta_name"],
                "vmta_type": "office",
                "rdns": sender["vmta_name"],
                "sending_domain": sender["domain"],
                "smtp_user": sender["smtp_user"],
                "destination_email": rcpt,
                "pmta_job_id": job_id,
                "pmta_env_id": env_id,
            }
            fname = from_name or (bm.get("from_name") if bm else "") or sender["smtp_user"].split("@")[0].replace(".", " ").title()
            femail = from_email or (bm.get("from_email") if bm else "") or sender["smtp_user"]
            hdr = header_format or (bm.get("header_format") if bm else "") or (
                "From: [from_name] <[custom_domain]>\n"
                "To: <[email]>\n"
                "Subject: [subject]\n"
                "Date: [mail_date]\n"
                "MIME-Version: 1.0\n"
                'Content-Type: text/plain; charset="UTF-8"'
            )
            subj = subject_template or (bm.get("subject_template") if bm else "") or "Warmup Inbox Check [un_4]"
            btext = body_template or (bm.get("body_template") if bm else "") or "Hello,\n\nPre-warmup inbox check.\n\nRegards,"
            bmode = body_mode or (bm.get("body_mode") if bm else "text") or "text"

            mail_from, helo, msg_id, raw_msg = build_test_message(
                item_stub,
                {
                    "from_name": fname,
                    "from_email": femail,
                    "header_format": hdr,
                    "subject": subj,
                    "body_mode": bmode,
                    "body_raw": btext,
                    "body_text": btext,
                    "body_html": btext,
                },
            )
            res = inject_test_email(srv, mail_from=mail_from, rcpt_to=rcpt, helo=helo, raw_message=raw_msg)
            used_servers.add(int(srv["id"]))
            sent_rows.append({
                "env_id": env_id,
                "server_name": srv.get("name", ""),
                "sender": sender["smtp_user"],
                "vmta": sender["vmta_name"],
                "recipient": rcpt,
                "injected_ok": bool(res.get("ok")),
                "status": "queued_pmta" if res.get("ok") else "smtp_rejected",
                "dsn": "" if res.get("ok") else str(res.get("response") or "")[:300],
                "message_id": msg_id,
            })

    # Wait briefly & read real PMTA accounting outcome
    time.sleep(10)
    acct: dict[str, dict[str, Any]] = {}
    for sid in used_servers:
        srv = server_map.get(sid)
        if srv:
            acct.update(fetch_pmta_accounting_events(srv, job_ids=[job_id], lookback_minutes=15))

    for r in sent_rows:
        ev = acct.get(r["env_id"])
        if ev:
            parsed = parse_dsn_diagnostics(ev.get("type", ""), ev.get("bounceCat", ""), ev.get("dsnDiag", ""))
            r["status"] = parsed["status"]
            r["dsn"] = (ev.get("dsnDiag") or "")[:350]
        elif r["status"] == "queued_pmta":
            r["status"] = "deferred"
            r["dsn"] = "Queued in PowerMTA; awaiting remote MX response (check inbox in 10-20s)"

    return {"ok": True, "results": sent_rows}


def provision_warmup_smtp_users(bookmark_id: int) -> dict[str, Any]:
    """Create fresh Office 365 SMTP user(s) via Graph and deploy isolated pmtatest-o365 VMTAs onto bookmark servers."""
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_warmup_bookmarks WHERE id = %s", (int(bookmark_id),))
            bm = row_to_dict(cur.fetchone())
    if not bm:
        raise ValueError("Warmup bookmark not found")

    account_id = int(bm["account_id"])
    account = get_office_account(account_id, include_secrets=True)
    if not account:
        raise ValueError("Office account not found")

    server_ids = [int(x) for x in (bm.get("server_ids") or []) if str(x).isdigit()]
    servers = [s for sid in server_ids if (s := get_server(sid, include_secrets=True))]
    if not servers:
        raise ValueError("Select at least one PowerMTA server in the warmup plan.")

    db_domains = list_office_domains(account_id, verified_only=True)
    avail = [str(d["domain"]).strip().lower() for d in db_domains if d.get("domain") and not str(d["domain"]).lower().endswith(".onmicrosoft.com")]
    selected = [str(d).strip().lower() for d in (bm.get("selected_domains_json") or []) if str(d).strip()]
    target_domains = [d for d in avail if d in set(selected)] if selected else avail[:10]
    if not target_domains:
        target_domains = [str(d["domain"]).strip().lower() for d in db_domains if d.get("domain")][:5]
    if not target_domains:
        raise ValueError("No verified domains found on this Office account.")

    n_per_dom = max(1, min(int(bm.get("users_per_domain") or 1), 10))
    dist_mode = str(bm.get("distribute_mode") or "replicate")

    token = _account_token(account)
    chosen_sku, chosen_sku_name = _pick_exchange_sku(token, "")

    planned = []
    for dom in target_domains:
        for _ in range(n_per_dom):
            fn = random.choice(_FIRST_NAMES)
            ln = random.choice(_LAST_NAMES)
            suffix = "".join(random.choices(string.digits, k=3))
            local = f"{fn}.{ln}.{suffix}"
            planned.append({
                "domain": dom,
                "local": local,
                "upn": f"{local}@{dom}".lower(),
                "display_name": f"{fn.title()} {ln.title()}",
                "password": _generate_strong_password(14),
            })

    created_users: list[dict[str, Any]] = []
    errors: list[str] = []

    def _mk(spec: dict[str, Any]) -> dict[str, Any]:
        return _create_graph_user_with_retry(
            token,
            spec,
            chosen_sku=chosen_sku,
            chosen_sku_name=chosen_sku_name,
            include_name_parts=False,
        )

    with ThreadPoolExecutor(max_workers=min(8, len(planned))) as pool:
        for fut in as_completed([pool.submit(_mk, p) for p in planned]):
            r = fut.result()
            if r.get("ok"):
                created_users.append(r)
            else:
                errors.append(str(r.get("error") or "Unknown error"))

    if not created_users:
        raise RuntimeError(f"Failed creating Office warmup users: {errors[0] if errors else 'Unknown error'}")

    time.sleep(6)

    user_srv_map: dict[str, list[dict[str, Any]]] = {u["user_principal_name"]: [] for u in created_users}
    deploy_results = []
    for s_idx, srv in enumerate(servers):
        assigned = (
            [u for i, u in enumerate(created_users) if i % len(servers) == s_idx]
            if dist_mode == "split" and len(servers) > 1
            else list(created_users)
        )
        if not assigned:
            continue
        dres = deploy_office_test_vmtas_to_server(srv, assigned)
        deploy_results.append({"server_id": int(srv["id"]), "server_name": srv.get("name"), **dres})
        for d in dres.get("deployed") or []:
            user_srv_map.setdefault(d["user_principal_name"], []).append({
                "server_id": d["server_id"],
                "server_name": d["server_name"],
                "vmta_name": d["vmta_name"],
                "conf_file": d["conf_file"],
                "active": True,
            })

    with get_app_conn() as conn:
        with conn.cursor() as cur:
            for u in created_users:
                cur.execute(
                    """
                    INSERT INTO office_test_users (
                        account_id, account_name, domain, graph_user_id,
                        user_principal_name, display_name, sku_id, sku_name,
                        password_enc, deployed_servers, status
                    ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'active')
                    """,
                    (
                        account_id,
                        str(account.get("name") or ""),
                        u["domain"],
                        u["graph_user_id"],
                        u["user_principal_name"],
                        u["display_name"],
                        u["sku_id"],
                        u["sku_name"],
                        encrypt_app_secret(u["password"]),
                        psycopg2.extras.Json(user_srv_map.get(u["user_principal_name"]) or []),
                    ),
                )

    return {
        "ok": True,
        "users_created": len(created_users),
        "domains_count": len(target_domains),
        "deploy_results": deploy_results,
    }


def _collect_account_warmup_senders(
    account_id: int,
    server_ids: list[int],
    *,
    purpose: str | None = "warmup",
) -> list[dict[str, Any]]:
    """Return isolated SMTP VMTAs created by THIS app for this Office account on the chosen server(s)."""
    senders: list[dict[str, Any]] = []
    seen: set[tuple[int, str]] = set()
    srv_set = set(int(x) for x in server_ids) if server_ids else set()

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if purpose == "warmup":
                cur.execute(
                    """
                    SELECT id, user_principal_name, domain, deployed_servers,
                           COALESCE(user_purpose, 'warmup') AS user_purpose,
                           COALESCE(last_placement, '') AS last_placement
                    FROM office_test_users
                    WHERE account_id = %s AND status = 'active'
                      AND COALESCE(user_purpose, 'warmup') != 'test'
                    ORDER BY id DESC
                    """,
                    (int(account_id),),
                )
            elif purpose == "test":
                cur.execute(
                    """
                    SELECT id, user_principal_name, domain, deployed_servers,
                           COALESCE(user_purpose, 'warmup') AS user_purpose,
                           COALESCE(last_placement, '') AS last_placement
                    FROM office_test_users
                    WHERE account_id = %s AND status = 'active'
                      AND user_purpose = 'test'
                    ORDER BY id DESC
                    """,
                    (int(account_id),),
                )
            else:
                cur.execute(
                    """
                    SELECT id, user_principal_name, domain, deployed_servers,
                           COALESCE(user_purpose, 'warmup') AS user_purpose,
                           COALESCE(last_placement, '') AS last_placement
                    FROM office_test_users
                    WHERE account_id = %s AND status = 'active'
                    ORDER BY id DESC
                    """,
                    (int(account_id),),
                )
            for row in cur.fetchall() or []:
                for d in row.get("deployed_servers") or []:
                    if not d.get("active", True):
                        continue
                    sid = int(d.get("server_id") or 0)
                    if srv_set and sid not in srv_set:
                        continue
                    vname = str(d.get("vmta_name") or "")
                    key = (sid, vname)
                    if sid and vname and key not in seen:
                        seen.add(key)
                        senders.append({
                            "user_id": int(row["id"]),
                            "server_id": sid,
                            "server_name": d.get("server_name", ""),
                            "sending_ip": "",
                            "vmta_name": vname,
                            "vmta_type": "office",
                            "smtp_user": row["user_principal_name"],
                            "domain": row["domain"],
                            "user_purpose": row.get("user_purpose") or "warmup",
                            "last_placement": row.get("last_placement") or "",
                        })
    return senders


def execute_warmup_day(bookmark_id: int, *, manual_volume: int | None = None) -> dict[str, Any]:
    """Execute one controlled warmup day for a bookmarked Office account and log results."""
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_warmup_bookmarks WHERE id = %s", (int(bookmark_id),))
            bm = row_to_dict(cur.fetchone())
            if not bm:
                raise ValueError("Warmup bookmark not found")
            if not bm.get("warmup_list_id"):
                raise ValueError("Assign a warmup email list to this account before running warmup.")
            cur.execute(
                "SELECT email, provider FROM office_warmup_list_emails WHERE list_id = %s AND active = TRUE ORDER BY id",
                (int(bm["warmup_list_id"]),),
            )
            recipients = rows_to_list(cur.fetchall())

    if not recipients:
        raise ValueError("The assigned warmup email list has no active addresses.")

    account_id = int(bm["account_id"])
    server_ids = [int(x) for x in (bm.get("server_ids") or []) if str(x).isdigit()]
    senders = _collect_account_warmup_senders(account_id, server_ids)

    # Auto-create fresh Office SMTP users & deploy to chosen server(s) if none exist yet!
    if not senders and bm.get("auto_create_users", True):
        provision_warmup_smtp_users(bookmark_id)
        senders = _collect_account_warmup_senders(account_id, server_ids)

    if not senders:
        raise ValueError(
            "No warmup SMTP VMTAs are deployed on the selected PowerMTA server(s) for this account. "
            "Click 'Create SMTP Users & Deploy' first."
        )

    next_day = int(bm.get("current_day") or 0) + 1
    if manual_volume is not None and int(manual_volume) > 0:
        raw_target_vol = int(manual_volume)
    else:
        raw_target_vol = compute_warmup_day_volume(bm, next_day)
    max_per_user = max(1, int(bm.get("max_per_user_per_day") or 25))
    target_vol = min(raw_target_vol, max_per_user * len(senders), 500)
    delay_sec = max(0.1, min(float(bm.get("delay_seconds") or 1.5), 60.0))

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO office_warmup_logs (
                    bookmark_id, account_id, warmup_day, run_date,
                    senders_used, target_volume, status, started_at
                ) VALUES (%s, %s, %s, CURRENT_DATE, %s, %s, 'running', NOW())
                RETURNING *
                """,
                (int(bookmark_id), account_id, next_day, min(len(senders), target_vol), target_vol),
            )
            wlog = row_to_dict(cur.fetchone())

    wlog_id = int(wlog["id"])
    pmta_job_id = f"wm_{bookmark_id}_{wlog_id}"
    server_map = {int(s["id"]): s for s in list_servers(include_secrets=True)}

    random.shuffle(recipients)
    sent_items = []
    sent_count = 0
    error_count = 0
    used_servers: set[int] = set()

    for idx in range(target_vol):
        sender = senders[idx % len(senders)]
        rcpt = recipients[idx % len(recipients)]
        srv = server_map.get(int(sender["server_id"]))
        if not srv:
            error_count += 1
            continue

        uid = f"WM-{wlog_id}-{idx + 1:03d}"
        env_id = f"wenv_{wlog_id}_{idx + 1}"
        item_stub = {
            "test_uid": uid,
            "run_id": wlog_id,
            "server_name": srv.get("name", ""),
            "sending_ip": sender.get("sending_ip") or srv.get("main_ip", ""),
            "vmta_name": sender["vmta_name"],
            "vmta_type": "office",
            "rdns": sender["vmta_name"],
            "sending_domain": sender["domain"],
            "smtp_user": sender["smtp_user"],
            "destination_email": rcpt["email"],
            "pmta_job_id": pmta_job_id,
            "pmta_env_id": env_id,
        }
        custom_from_name = str(bm.get("from_name") or "").strip() or sender["smtp_user"].split("@")[0].replace(".", " ").title()
        custom_from_email = str(bm.get("from_email") or "").strip() or sender["smtp_user"]
        mail_from, helo, _mid, raw_msg = build_test_message(
            item_stub,
            {
                "from_name": custom_from_name,
                "from_email": custom_from_email,
                "header_format": str(bm.get("header_format") or ""),
                "subject": bm.get("subject_template") or "Quick update __Random_uniq[4,4,n]",
                "body_mode": str(bm.get("body_mode") or "text"),
                "body_raw": bm.get("body_template") or "Hello,\n\nQuick warmup check-in.\n\nRegards,",
                "body_text": bm.get("body_template") or "Hello,\n\nQuick warmup check-in.\n\nRegards,",
                "body_html": bm.get("body_template") or "<p>Hello,<br><br>Quick warmup check-in.</p>",
            },
        )
        res = inject_test_email(
            srv,
            mail_from=mail_from,
            rcpt_to=rcpt["email"],
            helo=helo,
            raw_message=raw_msg,
        )
        used_servers.add(int(srv["id"]))
        if res.get("ok"):
            sent_count += 1
            sent_items.append({
                "env_id": env_id,
                "server_id": int(srv["id"]),
                "server_name": srv.get("name", ""),
                "sender": sender["smtp_user"],
                "vmta": sender["vmta_name"],
                "recipient": rcpt["email"],
                "status": "queued_pmta",
                "dsn": "",
            })
        else:
            error_count += 1
            sent_items.append({
                "env_id": env_id,
                "server_id": int(srv["id"]),
                "server_name": srv.get("name", ""),
                "sender": sender["smtp_user"],
                "vmta": sender["vmta_name"],
                "recipient": rcpt["email"],
                "status": "error",
                "dsn": str(res.get("response") or "")[:240],
            })
        time.sleep(delay_sec)

    # Wait briefly & collect REAL remote PMTA accounting outcomes (d.csv / b.csv)
    time.sleep(12)
    smtp_accepted = 0
    bounced = 0
    acct_all: dict[str, dict[str, Any]] = {}
    for sid in used_servers:
        srv = server_map.get(sid)
        if srv:
            acct_all.update(fetch_pmta_accounting_events(srv, job_ids=[pmta_job_id], lookback_minutes=30))

    for it in sent_items:
        ev = acct_all.get(it["env_id"])
        if ev:
            parsed = parse_dsn_diagnostics(ev.get("type", ""), ev.get("bounceCat", ""), ev.get("dsnDiag", ""))
            it["status"] = parsed["status"]
            it["dsn"] = (ev.get("dsnDiag") or "")[:300]
            if ev.get("type") == "d":
                smtp_accepted += 1
            elif ev.get("type") == "b":
                bounced += 1
        elif it["status"] == "queued_pmta":
            it["status"] = "deferred"
            it["dsn"] = "Queued in PowerMTA, awaiting remote MX delivery"

    final_status = "completed" if sent_count > 0 else "failed"
    target_days_bm = int(bm.get("target_days") or 30)
    finished_manual_plan = final_status == "completed" and next_day >= target_days_bm
    bm_status = "finished_warmup" if finished_manual_plan else bm.get("status", "active")

    # Safety auto-pause if bounce rate exceeds configured threshold
    bounce_limit = float(bm.get("bounce_pause_pct") or 20.0)
    if sent_count >= 3 and (bounced / sent_count) * 100.0 >= bounce_limit:
        bm_status = "paused"
        final_status = "paused_high_bounce"
        finished_manual_plan = False

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                UPDATE office_warmup_logs
                SET sent_count = %s,
                    smtp_accepted_count = %s,
                    bounced_count = %s,
                    error_count = %s,
                    status = %s,
                    details_json = %s,
                    finished_at = NOW()
                WHERE id = %s
                RETURNING *
                """,
                (
                    sent_count,
                    smtp_accepted,
                    bounced,
                    error_count,
                    final_status,
                    psycopg2.extras.Json(sent_items[:250]),
                    wlog_id,
                ),
            )
            updated_log = row_to_dict(cur.fetchone())
            cur.execute(
                """
                UPDATE office_warmup_bookmarks
                SET current_day = %s,
                    status = %s,
                    last_run_date = CURRENT_DATE,
                    last_run_status = %s,
                    updated_at = NOW()
                WHERE id = %s
                """,
                (next_day, bm_status, final_status, int(bookmark_id)),
            )
            total_sent_bm = sent_count
            if finished_manual_plan:
                cur.execute(
                    "SELECT COALESCE(SUM(sent_count), 0) AS tot FROM office_warmup_logs WHERE account_id = %s",
                    (int(bm.get("account_id") or 0),),
                )
                rtot = cur.fetchone()
                if rtot:
                    total_sent_bm = max(int(rtot.get("tot") or 0), sent_count)

    if finished_manual_plan:
        try:
            from app.pulse_telegram import notify_warmup_completed

            notify_warmup_completed(
                account_name=str(bm.get("account_name") or f"Account #{bm.get('account_id')}"),
                completed_days=next_day,
                target_days=target_days_bm,
                source="manual_finished",
                total_sent=total_sent_bm,
            )
        except Exception:
            pass

    return updated_log


# ---------------------------------------------------------------------------
# Simple 100% Manual Warmup Mode (User controls every test & every drop)
# ---------------------------------------------------------------------------

def set_office_warmup_label(account_id: int, label: str, *, cleanup_vmtas: bool = False) -> dict[str, Any]:
    """Label an Office account as 'in_warmup' (active), 'finished_warmup', 'warmed_up', or 'none'."""
    lbl = str(label or "none").strip().lower()
    if cleanup_vmtas:
        try:
            cleanup_office_test_vmtas(account_id=int(account_id))
        except Exception as exc:
            log.warning("Cleanup VMTAs error: %s", exc)

    if lbl == "none":
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM office_warmup_bookmarks WHERE account_id = %s", (int(account_id),))
        _sync_account_label_to_main_app(int(account_id), "")
        return {"ok": True, "account_id": int(account_id), "label": "none"}

    if lbl == "warmed_up":
        status_val = "warmed_up"
    elif lbl == "finished_warmup":
        status_val = "finished_warmup"
    else:
        status_val = "active"
    account = get_office_account(int(account_id))
    if not account:
        raise ValueError("Office account not found")

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_warmup_bookmarks WHERE account_id = %s", (int(account_id),))
            existing = cur.fetchone()
            prev_status = str((existing or {}).get("status") or "").strip().lower()
            if existing:
                cur.execute(
                    "UPDATE office_warmup_bookmarks SET status = %s, auto_daily = FALSE, updated_at = NOW() WHERE account_id = %s RETURNING *",
                    (status_val, int(account_id)),
                )
                row = row_to_dict(cur.fetchone())
            else:
                cur.execute(
                    """
                    INSERT INTO office_warmup_bookmarks (
                        account_id, account_name, primary_domain, status, auto_daily
                    ) VALUES (%s, %s, %s, %s, FALSE)
                    RETURNING *
                    """,
                    (int(account_id), str(account.get("name") or ""), str(account.get("primary_domain") or ""), status_val),
                )
                row = row_to_dict(cur.fetchone())

            # When explicitly marked Warmed Up, disable Auto Warmup so it doesn't stay active in schedules
            if status_val == "warmed_up":
                cur.execute(
                    """
                    UPDATE office_auto_warmup_configs
                    SET enabled = FALSE,
                        status = CASE WHEN status = 'completed' THEN 'completed' ELSE 'paused' END,
                        updated_at = NOW()
                    WHERE account_id = %s
                    """,
                    (int(account_id),),
                )
    if status_val == "warmed_up" and prev_status != "warmed_up":
        try:
            from app.pulse_telegram import notify_warmup_completed

            notify_warmup_completed(
                account_name=str(account.get("name") or f"Account #{account_id}"),
                completed_days=int((row or {}).get("current_day") or 0),
                target_days=int((row or {}).get("target_days") or 0),
                source="manual",
            )
        except Exception:
            pass
    out_label = "warmed_up" if status_val == "warmed_up" else ("finished_warmup" if status_val == "finished_warmup" else "in_warmup")
    main_lbl = "warmed_up" if status_val == "warmed_up" else "warming_up"
    _sync_account_label_to_main_app(int(account_id), main_lbl)
    return {"ok": True, "bookmark": row, "label": out_label}


def _ensure_manual_warmup_senders(
    *,
    account_id: int,
    domains: list[str],
    users_per_domain: int,
    server_ids: list[int],
    distribute_mode: str = "replicate",
    reuse_existing: bool = True,
    sku_id: str = "",
    user_purpose: str = "warmup",
    display_name: Any = "",
) -> tuple[list[dict[str, Any]], int]:
    """Ensure active isolated SMTP users exist for the chosen domains & servers (fast $batch + parallel deploy)."""
    clean_doms = [str(d).strip().lower() for d in (domains or []) if str(d).strip()]
    if not clean_doms:
        raise ValueError("Check at least one domain on the selected Office account.")
    sids = [int(x) for x in (server_ids or []) if str(x).isdigit()]
    if not sids:
        raise ValueError("Check at least one PowerMTA server.")

    purpose = "test" if str(user_purpose or "").strip().lower() == "test" else "warmup"
    n_per_dom = max(1, min(int(users_per_domain or 1), 2000))
    dom_set = set(clean_doms)

    existing = [
        s for s in _collect_account_warmup_senders(int(account_id), sids, purpose=purpose)
        if str(s.get("domain") or "").lower() in dom_set
    ]

    # Check which domains already have enough deployed users on the chosen servers
    domains_needing: list[str] = []
    if reuse_existing and existing:
        for d in clean_doms:
            upns_on_dom = {s["smtp_user"] for s in existing if str(s.get("domain") or "").lower() == d}
            if len(upns_on_dom) < n_per_dom:
                domains_needing.append(d)
    else:
        domains_needing = list(clean_doms)

    created_upns: set[str] = set()
    created_count = 0
    if domains_needing:
        account = get_office_account(int(account_id), include_secrets=True)
        if not account:
            raise ValueError("Office account not found")
        servers = [s for sid in sids if (s := get_server(sid, include_secrets=True))]
        if not servers:
            raise ValueError("Selected PowerMTA server(s) not found")

        token = _account_token(account)
        chosen_sku, chosen_sku_name = _pick_exchange_sku(
            token,
            str(sku_id or "").strip(),
            cache_key=str(account.get("tenant_id") or account_id),
        )
        planned: list[dict[str, Any]] = []
        used_locals: set[str] = set()
        for dom in domains_needing:
            have = len({s["smtp_user"] for s in existing if str(s.get("domain") or "").lower() == dom}) if reuse_existing else 0
            need = max(1, n_per_dom - have)
            for _ in range(need):
                fn = random.choice(_FIRST_NAMES)
                ln = random.choice(_LAST_NAMES)
                suffix = "".join(random.choices(string.digits, k=4))
                local = f"{fn}.{ln}.{suffix}"
                while f"{local}@{dom}" in used_locals:
                    suffix = "".join(random.choices(string.digits, k=4))
                    local = f"{fn}.{ln}.{suffix}"
                used_locals.add(f"{local}@{dom}")
                planned.append({
                    "domain": dom,
                    "local": local,
                    "upn": f"{local}@{dom}".lower(),
                    "display_name": f"{fn.title()} {ln.title()}",
                    "password": _generate_strong_password(14),
                })
        _apply_custom_display_names(planned, _parse_custom_display_names(display_name))

        # STEP 1: Create all planned users via Microsoft Graph $batch (20 users per HTTP POST!)
        create_reqs = []
        spec_by_id: dict[str, dict[str, Any]] = {}
        for idx, spec in enumerate(planned, 1):
            rid = str(idx)
            spec_by_id[rid] = spec
            create_reqs.append({
                "id": rid,
                "method": "POST",
                "url": "/users",
                "headers": {"Content-Type": "application/json"},
                "body": {
                    "accountEnabled": True,
                    "displayName": spec["display_name"],
                    "mailNickname": spec["local"].replace(".", "")[:60],
                    "userPrincipalName": spec["upn"],
                    "usageLocation": "US",
                    "passwordProfile": {"forceChangePasswordNextSignIn": False, "password": spec["password"]},
                },
            })

        batch_res = _graph_batch(token, create_reqs, chunk_size=20)
        created_users: list[dict[str, Any]] = []
        errs: list[str] = []
        for rid, spec in spec_by_id.items():
            resp = batch_res.get(rid) or {}
            st = int(resp.get("status") or 0)
            body = resp.get("body") or {}
            gid = str(body.get("id") or "") if isinstance(body, dict) else ""
            if 200 <= st < 300 and gid:
                created_users.append({
                    "ok": True,
                    "graph_user_id": gid,
                    "user_principal_name": spec["upn"],
                    "display_name": spec["display_name"],
                    "domain": spec["domain"],
                    "password": spec["password"],
                    "sku_id": chosen_sku,
                    "sku_name": chosen_sku_name,
                })
            else:
                msg = (body.get("error") or {}).get("message") if isinstance(body, dict) else str(body)
                errs.append(f"HTTP {st}: {str(msg or 'Graph create failed')[:180]}")

        if not created_users and not existing:
            raise RuntimeError(f"Failed creating Office SMTP users: {errs[0] if errs else 'Unknown error'}")

        if created_users:
            created_count = len(created_users)
            created_upns = {str(u["user_principal_name"]).lower() for u in created_users}
            user_srv_map: dict[str, list[dict[str, Any]]] = {u["user_principal_name"]: [] for u in created_users}
            deploy_errs: list[str] = []

            # STEP 2: Run Graph $batch license assignment AND PowerMTA 1-shot tar VMTA deploy IN PARALLEL!
            def _assign_licenses_batch() -> None:
                if not chosen_sku:
                    return
                lic_reqs = [
                    {
                        "id": str(i),
                        "method": "POST",
                        "url": f"/users/{urllib.parse.quote(u['graph_user_id'])}/assignLicense",
                        "headers": {"Content-Type": "application/json"},
                        "body": {
                            "addLicenses": [{"skuId": chosen_sku, "disabledPlans": []}],
                            "removeLicenses": [],
                        },
                    }
                    for i, u in enumerate(created_users, 1)
                    if u.get("graph_user_id")
                ]
                if lic_reqs:
                    try:
                        _graph_batch(token, lic_reqs, chunk_size=20)
                    except Exception as exc:
                        log.warning("Batch assignLicense warning: %s", exc)

            def _deploy_all_servers() -> None:
                srv_jobs = []
                for s_idx, srv in enumerate(servers):
                    assigned = (
                        [u for i, u in enumerate(created_users) if i % len(servers) == s_idx]
                        if distribute_mode == "split" and len(servers) > 1
                        else list(created_users)
                    )
                    if assigned:
                        srv_jobs.append((srv, assigned))
                with ThreadPoolExecutor(max_workers=min(8, max(1, len(srv_jobs)))) as pool:
                    fmap = {pool.submit(deploy_office_test_vmtas_to_server, srv, assigned): srv for srv, assigned in srv_jobs}
                    for fut in as_completed(fmap):
                        srv = fmap[fut]
                        dres = fut.result()
                        if not dres.get("ok"):
                            deploy_errs.append(f"{srv.get('name')}: {dres.get('message')}")
                        for d in dres.get("deployed") or []:
                            user_srv_map.setdefault(d["user_principal_name"], []).append({
                                "server_id": d["server_id"],
                                "server_name": d["server_name"],
                                "vmta_name": d["vmta_name"],
                                "conf_file": d["conf_file"],
                                "active": True,
                            })

            with ThreadPoolExecutor(max_workers=2) as par:
                f_lic = par.submit(_assign_licenses_batch)
                f_pmta = par.submit(_deploy_all_servers)
                f_lic.result()
                f_pmta.result()

            # STEP 3: Single bulk DB insert via execute_values
            rows_to_insert = [
                (
                    int(account_id),
                    str(account.get("name") or ""),
                    u["domain"],
                    u["graph_user_id"],
                    u["user_principal_name"],
                    u["display_name"],
                    u["sku_id"],
                    u["sku_name"],
                    encrypt_app_secret(u["password"]),
                    psycopg2.extras.Json(user_srv_map.get(u["user_principal_name"]) or []),
                    purpose,
                )
                for u in created_users
            ]
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    psycopg2.extras.execute_values(
                        cur,
                        """
                        INSERT INTO office_test_users (
                            account_id, account_name, domain, graph_user_id,
                            user_principal_name, display_name, sku_id, sku_name,
                            password_enc, deployed_servers, user_purpose, status
                        ) VALUES %s
                        """,
                        rows_to_insert,
                        template="(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'active')",
                    )
            if deploy_errs and not any(user_srv_map.values()):
                raise RuntimeError("PowerMTA VMTA deploy failed: " + "; ".join(deploy_errs))

    all_senders = [
        s for s in _collect_account_warmup_senders(int(account_id), sids, purpose=purpose)
        if str(s.get("domain") or "").lower() in dom_set
    ]
    if created_upns:
        all_senders.sort(key=lambda s: 0 if str(s.get("smtp_user") or "").lower() in created_upns else 1)
    if not all_senders:
        raise RuntimeError("No active warmup SMTP VMTAs are available on the selected PowerMTA server(s).")
    return all_senders, created_count


def list_account_warmup_users_detailed(
    account_id: int,
    *,
    purpose: str | None = None,
) -> list[dict[str, Any]]:
    """Return created warmup/test SMTP user records for an Office account (optionally filtered by purpose)."""
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if purpose == "warmup":
                cur.execute(
                    """
                    SELECT id, account_id, account_name, domain, graph_user_id,
                           user_principal_name, display_name, sku_name,
                           deployed_servers, status, created_at,
                           COALESCE(user_purpose, 'warmup') AS user_purpose,
                           COALESCE(last_placement, '') AS last_placement,
                           COALESCE(last_placement_detail, '') AS last_placement_detail,
                           last_tested_at
                    FROM office_test_users
                    WHERE account_id = %s AND status = 'active'
                      AND COALESCE(user_purpose, 'warmup') != 'test'
                    ORDER BY id DESC
                    LIMIT 500
                    """,
                    (int(account_id),),
                )
            elif purpose == "test":
                cur.execute(
                    """
                    SELECT id, account_id, account_name, domain, graph_user_id,
                           user_principal_name, display_name, sku_name,
                           deployed_servers, status, created_at,
                           COALESCE(user_purpose, 'warmup') AS user_purpose,
                           COALESCE(last_placement, '') AS last_placement,
                           COALESCE(last_placement_detail, '') AS last_placement_detail,
                           last_tested_at
                    FROM office_test_users
                    WHERE account_id = %s AND status = 'active'
                      AND user_purpose = 'test'
                    ORDER BY id DESC
                    LIMIT 500
                    """,
                    (int(account_id),),
                )
            else:
                cur.execute(
                    """
                    SELECT id, account_id, account_name, domain, graph_user_id,
                           user_principal_name, display_name, sku_name,
                           deployed_servers, status, created_at,
                           COALESCE(user_purpose, 'warmup') AS user_purpose,
                           COALESCE(last_placement, '') AS last_placement,
                           COALESCE(last_placement_detail, '') AS last_placement_detail,
                           last_tested_at
                    FROM office_test_users
                    WHERE account_id = %s AND status = 'active'
                    ORDER BY id DESC
                    LIMIT 500
                    """,
                    (int(account_id),),
                )
            return rows_to_list(cur.fetchall())


def get_account_domain_inbox_map(account_id: int) -> dict[str, dict[str, Any]]:
    """Return latest tested Inbox/Spam placement per domain for an Office account."""
    out: dict[str, dict[str, Any]] = {}
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT LOWER(domain) AS domain, last_placement, last_placement_detail, last_tested_at
                FROM office_test_users
                WHERE account_id = %s AND status = 'active' AND COALESCE(last_placement, '') != ''
                ORDER BY last_tested_at DESC NULLS LAST, id DESC
                """,
                (int(account_id),),
            )
            for row in cur.fetchall() or []:
                dom = str(row.get("domain") or "").strip().lower()
                if dom and dom not in out:
                    out[dom] = {
                        "placement": row.get("last_placement") or "",
                        "detail": row.get("last_placement_detail") or "",
                        "tested_at": row["last_tested_at"].isoformat() if row.get("last_tested_at") else None,
                    }
    return out


def create_manual_warmup_users(data: dict[str, Any]) -> dict[str, Any]:
    """Explicitly create fresh Office 365 SMTP user(s) on checked domain(s) and deploy VMTAs to checked PMTA server(s)."""
    t0 = time.monotonic()
    account_id = int(data.get("account_id") or 0)
    if not account_id:
        raise ValueError("Choose an Office account first.")
    domains = [str(d).strip().lower() for d in (data.get("domains") or []) if str(d).strip()]
    if not domains:
        raise ValueError("Check at least one domain to create SMTP user(s) on.")
    server_ids = [int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()]
    if not server_ids:
        raise ValueError("Check at least one PowerMTA server to add the SMTP VMTA(s) to.")
    users_per_domain = max(1, min(int(data.get("users_per_domain") or 1), 50))
    distribute_mode = str(data.get("distribute_mode") or "replicate").strip().lower()
    user_purpose = "test" if str(data.get("user_purpose") or "").strip().lower() == "test" else "warmup"
    sku_id = str(data.get("sku_id") or "").strip()
    display_name = data.get("display_names") if data.get("display_names") is not None else (data.get("display_name") or "")

    senders, created_cnt = _ensure_manual_warmup_senders(
        account_id=account_id,
        domains=domains,
        users_per_domain=users_per_domain,
        server_ids=server_ids,
        distribute_mode=distribute_mode,
        reuse_existing=False,
        sku_id=sku_id,
        user_purpose=user_purpose,
        display_name=display_name,
    )
    elapsed = round(time.monotonic() - t0, 2)
    return {
        "ok": True,
        "users_created": created_cnt,
        "user_purpose": user_purpose,
        "elapsed_seconds": elapsed,
        "senders": senders,
        "users": list_account_warmup_users_detailed(account_id),
        "domain_inbox_map": get_account_domain_inbox_map(account_id),
    }


# Ultra-clean, zero-trigger conversational pool for popup Domain Inbox Testing
_CLEAN_TEST_HEADER = (
    'From: [from_name] <[custom_domain]>\n'
    'To: <[email]>\n'
    'Subject: [subject]\n'
    'Date: [mail_date]\n'
    'MIME-Version: 1.0\n'
    'Content-Type: text/plain; charset="UTF-8"'
)
_CLEAN_TEST_FROMS = [
    "Daniel Cooper", "Hannah Lindqvist", "Claire Foster", "Oliver Bennett",
    "Emma Brooks", "Nathan Hughes", "Maya Collins", "Lucas Martin",
    "Julia Anderson", "Owen Carter", "Grace Turner", "Henry Phillips",
]
_CLEAN_TEST_SUBJECTS = [
    "Quick check-in",
    "Following up on our notes",
    "Brief update for this week",
    "Question about tomorrow",
    "Checking in",
    "Short note on our schedule",
]
_CLEAN_TEST_BODIES = [
    "Hi,\n\nJust checking in to see if everything is still on track for this week. Let me know whenever you have a minute.\n\nBest regards,",
    "Hello,\n\nWanted to send a quick note to follow up on our earlier conversation. Hope your week is going well.\n\nThanks,",
    "Hi there,\n\nSharing a brief update from my side so we stay aligned on the timing. Feel free to reply if anything changed.\n\nBest,",
    "Hello,\n\nJust touching base ahead of the end of the week. Let me know what time works best on your side.\n\nWarm regards,",
]


def run_popup_domain_test(data: dict[str, Any]) -> dict[str, Any]:
    """Test 1 or all popup test users with an ultra-clean conversational email and return green INBOX domains."""
    account_id = int(data.get("account_id") or 0)
    if not account_id:
        raise ValueError("Choose an Office account first.")
    raw_uids = [int(x) for x in (data.get("user_ids") or []) if str(x).isdigit()]
    raw_mb_ids = [int(x) for x in (data.get("mailbox_ids") or []) if str(x).isdigit()]
    wait_seconds = max(8, min(int(data.get("wait_seconds") or 18), 45))

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if raw_uids:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s AND id = ANY(%s) AND status = 'active' ORDER BY id ASC",
                    (account_id, raw_uids),
                )
            else:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s AND status = 'active' AND user_purpose = 'test' ORDER BY id ASC",
                    (account_id,),
                )
            user_rows = rows_to_list(cur.fetchall())

            if raw_mb_ids:
                cur.execute("SELECT * FROM test_mailboxes WHERE id = ANY(%s) AND active = TRUE ORDER BY id ASC", (raw_mb_ids,))
            else:
                cur.execute("SELECT * FROM test_mailboxes WHERE active = TRUE ORDER BY id ASC LIMIT 3")
            mailboxes = rows_to_list(cur.fetchall())

    if not user_rows:
        raise ValueError("No test users found to test. Create test users in the popup first.")
    if not mailboxes:
        raise ValueError("Select at least one saved Test Mailbox to check Inbox vs Spam.")

    server_map = {int(s["id"]): s for s in list_servers(include_secrets=True)}
    job_id = f"poptest_{account_id}_{int(time.time())}"

    # Build clean send jobs (1 VMTA slot per user x selected test mailboxes)
    jobs: list[dict[str, Any]] = []
    for u_idx, u in enumerate(user_rows):
        upn = str(u.get("user_principal_name") or "").strip().lower()
        dom = str(u.get("domain") or "").strip().lower()
        deployed = [d for d in (u.get("deployed_servers") or []) if d.get("active", True)]
        chosen_slot = None
        for d in deployed:
            sid = int(d.get("server_id") or 0)
            if sid in server_map:
                chosen_slot = (sid, server_map[sid], d)
                break
        if not chosen_slot:
            continue
        sid, srv, dslot = chosen_slot
        from_name = _CLEAN_TEST_FROMS[u_idx % len(_CLEAN_TEST_FROMS)]
        subject = _CLEAN_TEST_SUBJECTS[u_idx % len(_CLEAN_TEST_SUBJECTS)]
        body_text = _CLEAN_TEST_BODIES[u_idx % len(_CLEAN_TEST_BODIES)]

        for m_idx, mb in enumerate(mailboxes, 1):
            rcpt = str(mb.get("email") or "").strip().lower()
            if "@" not in rcpt:
                continue
            uid_code = f"PT-{account_id}-{u['id']}-{int(time.time()) % 10000}-{m_idx}"
            jobs.append({
                "user_id": int(u["id"]),
                "smtp_user": upn,
                "domain": dom,
                "server_id": sid,
                "server": srv,
                "server_name": srv.get("name", ""),
                "vmta_name": str(dslot.get("vmta_name") or ""),
                "mailbox": mb,
                "rcpt": rcpt,
                "test_uid": uid_code,
                "env_id": f"pt_{u['id']}_{m_idx}_{int(time.time()) % 100000}",
                "from_name": from_name,
                "subject": subject,
                "body_text": body_text,
            })

    if not jobs:
        raise ValueError("Selected test user(s) have no active PowerMTA server VMTAs.")

    def _inject_one(j: dict[str, Any]) -> dict[str, Any]:
        srv = j["server"]
        item_stub = {
            "test_uid": j["test_uid"],
            "run_id": 0,
            "server_name": j["server_name"],
            "sending_ip": srv.get("main_ip", ""),
            "vmta_name": j["vmta_name"],
            "vmta_type": "office",
            "rdns": j["vmta_name"],
            "sending_domain": j["domain"],
            "smtp_user": j["smtp_user"],
            "destination_email": j["rcpt"],
            "pmta_job_id": job_id,
            "pmta_env_id": j["env_id"],
        }
        mail_from, helo, msg_id, raw_msg = build_test_message(
            item_stub,
            {
                "from_name": j["from_name"],
                "from_email": j["smtp_user"],
                "header_format": _CLEAN_TEST_HEADER,
                "subject": j["subject"],
                "body_mode": "text",
                "body_raw": j["body_text"],
                "body_text": j["body_text"],
                "body_html": j["body_text"],
            },
        )
        res = inject_test_email(srv, mail_from=mail_from, rcpt_to=j["rcpt"], helo=helo, raw_message=raw_msg)
        m_sub = re.search(r"(?im)^subject:\s*(.+)$", raw_msg)
        sent_subj = m_sub.group(1).strip() if m_sub else j["subject"]
        return {
            "user_id": j["user_id"],
            "smtp_user": j["smtp_user"],
            "domain": j["domain"],
            "server_id": j["server_id"],
            "server_name": j["server_name"],
            "vmta_name": j["vmta_name"],
            "mailbox": j["mailbox"],
            "rcpt": j["rcpt"],
            "test_uid": j["test_uid"],
            "message_id": msg_id,
            "sent_subject": sent_subj,
            "from_name": j["from_name"],
            "ok": bool(res.get("ok")),
            "smtp_response": str(res.get("response") or "")[:200],
        }

    # Inject all clean test emails in parallel!
    injected: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=min(20, max(1, len(jobs)))) as pool:
        for fut in as_completed([pool.submit(_inject_one, j) for j in jobs]):
            injected.append(fut.result())

    # Poll IMAP across selected saved test mailboxes until all resolve or wait_seconds elapses
    by_mb_id: dict[int, tuple[dict[str, Any], list[dict[str, Any]]]] = {}
    for row in injected:
        if not row["ok"]:
            continue
        mb = row["mailbox"]
        if str(mb.get("protocol") or "imap").lower() == "none" or not mb.get("imap_host"):
            continue
        mid = int(mb["id"])
        if mid not in by_mb_id:
            by_mb_id[mid] = (mb, [])
        by_mb_id[mid][1].append({
            "test_uid": row["test_uid"],
            "message_id": row["message_id"],
            "sent_subject": row["sent_subject"],
            "smtp_user": row["smtp_user"],
            "sending_ip": "",
        })

    imap_resolved: dict[str, dict[str, Any]] = {}
    total_expect = sum(len(v[1]) for v in by_mb_id.values())
    if total_expect > 0:
        from app.mailbox_verifier import verify_mailbox_deliveries
        deadline = time.monotonic() + wait_seconds
        time.sleep(min(5.0, wait_seconds))
        while True:
            pending_mb = [
                (mb, [t for t in targets if t["test_uid"] not in imap_resolved])
                for mb, targets in by_mb_id.values()
            ]
            pending_mb = [(mb, tlist) for mb, tlist in pending_mb if tlist]
            if not pending_mb:
                break

            def _check_mb(mb_pair: tuple[dict[str, Any], list[dict[str, Any]]]) -> dict[str, Any]:
                mb_obj, tlist = mb_pair
                try:
                    return verify_mailbox_deliveries(mb_obj, tlist)
                except Exception as exc:
                    log.debug("Popup IMAP verify error for %s: %s", mb_obj.get("email"), exc)
                    return {}

            with ThreadPoolExecutor(max_workers=min(6, len(pending_mb))) as pool:
                for fut in as_completed([pool.submit(_check_mb, p) for p in pending_mb]):
                    out = fut.result() or {}
                    for uid_k, info in out.items():
                        if info.get("status") in ("delivered_inbox", "delivered_spam", "delivered_unknown"):
                            imap_resolved[uid_k] = info

            if len(imap_resolved) >= total_expect or time.monotonic() >= deadline:
                break
            time.sleep(min(4.0, max(1.0, deadline - time.monotonic())))

    # Aggregate results per user_id & per domain
    by_uid: dict[int, dict[str, Any]] = {}
    for row in injected:
        uid = int(row["user_id"])
        rec = by_uid.setdefault(uid, {
            "user_id": uid,
            "smtp_user": row["smtp_user"],
            "domain": row["domain"],
            "server_name": row["server_name"],
            "from_name": row["from_name"],
            "subject": row["sent_subject"],
            "inbox_count": 0,
            "spam_count": 0,
            "pending_count": 0,
            "failed_count": 0,
            "folder": "",
            "scl": None,
            "mailbox_results": [],
        })
        if not row["ok"]:
            rec["failed_count"] += 1
            rec["mailbox_results"].append({
                "email": row["rcpt"],
                "placement": "failed",
                "detail": row["smtp_response"] or "SMTP inject failed",
            })
            continue
        info = imap_resolved.get(row["test_uid"])
        if info:
            st = info.get("status")
            ev = info.get("evidence") or {}
            folder = info.get("folder") or ""
            scl = ev.get("scl")
            if st == "delivered_inbox":
                rec["inbox_count"] += 1
                pl = "inbox"
            elif st == "delivered_spam":
                rec["spam_count"] += 1
                pl = "spam"
            else:
                rec["pending_count"] += 1
                pl = "unknown"
            if folder and not rec["folder"]:
                rec["folder"] = folder
            if scl is not None and rec["scl"] is None:
                rec["scl"] = scl
            rec["mailbox_results"].append({
                "email": row["rcpt"],
                "placement": pl,
                "folder": folder,
                "scl": scl,
            })
        else:
            rec["pending_count"] += 1
            rec["mailbox_results"].append({
                "email": row["rcpt"],
                "placement": "pending",
                "detail": f"Not seen via IMAP within {wait_seconds}s",
            })

    # Compute final verdict per user and persist onto office_test_users!
    results: list[dict[str, Any]] = []
    inboxed_domains: set[str] = set()
    spam_domains: set[str] = set()
    db_updates: list[tuple[str, str, str, int]] = []
    for uid, rec in by_uid.items():
        if rec["inbox_count"] > 0 and rec["spam_count"] == 0:
            verdict = "inbox"
            detail = f"INBOX ({rec['inbox_count']}/{len(rec['mailbox_results'])})" + (f" · SCL {rec['scl']}" if rec["scl"] is not None else "")
            inboxed_domains.add(rec["domain"])
        elif rec["spam_count"] > 0:
            verdict = "spam"
            detail = f"SPAM ({rec['folder'] or 'Spam'})" + (f" · SCL {rec['scl']}" if rec["scl"] is not None else "")
            spam_domains.add(rec["domain"])
        elif rec["failed_count"] > 0 and rec["pending_count"] == 0:
            verdict = "failed"
            detail = "SMTP inject failed"
        else:
            verdict = "pending"
            detail = f"Pending / Not seen in {wait_seconds}s"
        rec["placement"] = verdict
        rec["detail"] = detail
        results.append(rec)
        db_updates.append((verdict, detail, verdict, uid))

    if db_updates:
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                for verdict, detail, st_val, uid in db_updates:
                    cur.execute(
                        """
                        UPDATE office_test_users
                        SET last_placement = %s,
                            last_placement_detail = %s,
                            last_test_status = %s,
                            last_tested_at = NOW()
                        WHERE id = %s
                        """,
                        (verdict, detail, st_val, uid),
                    )

    return {
        "ok": True,
        "job_id": job_id,
        "results": results,
        "inboxed_domains": sorted(inboxed_domains),
        "spam_domains": sorted(spam_domains),
        "users": list_account_warmup_users_detailed(account_id),
        "domain_inbox_map": get_account_domain_inbox_map(account_id),
    }


def delete_office_warmup_users(
    *,
    user_ids: list[int] | None = None,
    account_id: int | None = None,
    delete_from_office: bool = True,
    user_purpose: str | None = None,
) -> dict[str, Any]:
    """Delete selected (or all account) warmup/test SMTP users from Office 365 ($batch), PowerMTA VMTAs, and app DB."""
    uids = [int(x) for x in (user_ids or []) if str(x).isdigit()]
    if not uids and not account_id:
        raise ValueError("Specify user_ids or account_id to delete.")

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            if uids:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE id = ANY(%s)",
                    (uids,),
                )
            elif user_purpose == "test":
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s AND user_purpose = 'test'",
                    (int(account_id),),
                )
            elif user_purpose == "warmup":
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s AND COALESCE(user_purpose, 'warmup') != 'test'",
                    (int(account_id),),
                )
            else:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE account_id = %s",
                    (int(account_id),),
                )
            rows = rows_to_list(cur.fetchall())

    if not rows:
        return {
            "ok": True,
            "deleted_db": 0,
            "deleted_office": 0,
            "pmta_results": [],
            "office_errors": [],
        }

    # 1. Remove isolated pmtatest-o365-*.conf VMTAs from EVERY active PowerMTA server and reload PMTA
    # Sweeping all active servers by both exact conf_file AND auth-username/slug guarantees zero
    # orphaned .conf files even if deployed_servers was empty/stale or slug truncation differed.
    conf_by_srv: dict[int, set[str]] = {}
    all_emails: set[str] = set()
    all_servers = {int(s["id"]): s for s in list_servers(include_secrets=True)}
    for r in rows:
        upn = str(r.get("user_principal_name") or "").strip().lower()
        if "@" in upn:
            all_emails.add(upn)
        slug_raw = re.sub(r"[^a-z0-9]+", "-", upn).strip("-")
        expected_confs = set()
        if slug_raw:
            expected_confs.add(f"/etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-{slug_raw[:48]}.conf")
            expected_confs.add(f"/etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-{slug_raw[:56]}.conf")
            expected_confs.add(f"/etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-g-{slug_raw[:48]}.conf")
            expected_confs.add(f"/etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-g-{slug_raw[:56]}.conf")
        deployed = r.get("deployed_servers") or []
        for d in deployed:
            sid = int(d.get("server_id") or 0)
            cf = str(d.get("conf_file") or "").strip()
            if sid and cf:
                conf_by_srv.setdefault(sid, set()).add(cf)
            if sid:
                conf_by_srv.setdefault(sid, set()).update(expected_confs)
        for sid in all_servers:
            conf_by_srv.setdefault(sid, set()).update(expected_confs)

    # Run PowerMTA VMTA cleanup (parallel across servers) AND Graph API user deletion (parallel) SIMULTANEOUSLY!
    pmta_results: list[dict[str, Any]] = []
    deleted_office = 0
    office_errors: list[str] = []

    def _run_pmta_cleanups() -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        em_list = sorted(all_emails)
        valid_jobs = [
            (sid, srv, sorted(conf_by_srv.get(sid) or set()))
            for sid, srv in all_servers.items()
            if (conf_by_srv.get(sid) or em_list)
        ]
        if not valid_jobs:
            return out
        with ThreadPoolExecutor(max_workers=min(8, len(valid_jobs))) as pool:
            fmap = {
                pool.submit(
                    cleanup_office_test_vmtas_on_server,
                    srv,
                    flist,
                    match_emails=em_list,
                ): (sid, srv)
                for sid, srv, flist in valid_jobs
            }
            for fut in as_completed(fmap):
                sid, srv = fmap[fut]
                res = fut.result()
                out.append({"server_id": sid, "server_name": srv.get("name", ""), **res})
        return out

    def _run_graph_deletions() -> tuple[int, list[str]]:
        if not delete_from_office:
            return 0, []
        del_cnt = 0
        errs: list[str] = []
        by_acc: dict[int, list[dict[str, Any]]] = {}
        for r in rows:
            by_acc.setdefault(int(r["account_id"]), []).append(r)
        for aid, acc_rows in by_acc.items():
            account = get_office_account(aid, include_secrets=True)
            if not account:
                errs.append(f"Office account #{aid} not found for Graph deletion")
                continue
            try:
                token = _account_token(account)
            except GraphError as exc:
                errs.append(f"{account.get('name')}: Graph auth failed ({exc})")
                continue

            del_reqs = []
            req_map: dict[str, dict[str, Any]] = {}
            for idx, u in enumerate(acc_rows, 1):
                target_id = str(u.get("graph_user_id") or "").strip() or str(u.get("user_principal_name") or "").strip()
                if not target_id:
                    del_cnt += 1
                    continue
                rid = str(idx)
                req_map[rid] = u
                del_reqs.append({
                    "id": rid,
                    "method": "DELETE",
                    "url": f"/users/{urllib.parse.quote(target_id)}",
                })
            if del_reqs:
                try:
                    bres = _graph_batch(token, del_reqs, chunk_size=20)
                    for rid, u in req_map.items():
                        resp = bres.get(rid) or {}
                        st = int(resp.get("status") or 0)
                        if st in (200, 204, 404):
                            del_cnt += 1
                        else:
                            body = resp.get("body") or {}
                            msg = (body.get("error") or {}).get("message") if isinstance(body, dict) else str(body)
                            errs.append(f"{u.get('user_principal_name')}: HTTP {st} {str(msg)[:140]}")
                except GraphError as exc:
                    errs.append(f"{account.get('name')}: Graph batch delete failed ({exc})")
        return del_cnt, errs

    with ThreadPoolExecutor(max_workers=2) as top_pool:
        f_pmta = top_pool.submit(_run_pmta_cleanups)
        f_graph = top_pool.submit(_run_graph_deletions)
        pmta_results = f_pmta.result()
        deleted_office, office_errors = f_graph.result()

    pmta_errors = [
        f"{r.get('server_name') or r.get('server_id')}: {r.get('message') or 'cleanup failed'}"
        for r in pmta_results
        if not r.get("ok")
    ]
    failed_sids = {int(r.get("server_id") or 0) for r in pmta_results if not r.get("ok")}
    removed_vmtas_total = sum(int(r.get("removed") or 0) for r in pmta_results)

    # 3. Delete user row(s) from app database only for rows whose PowerMTA server(s) cleaned cleanly
    del_ids: list[int] = []
    for r in rows:
        row_sids = {int(d.get("server_id") or 0) for d in (r.get("deployed_servers") or []) if d.get("server_id")}
        if not failed_sids or not (row_sids & failed_sids):
            del_ids.append(int(r["id"]))
    if del_ids:
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM office_test_users WHERE id = ANY(%s)", (del_ids,))
    if del_ids or removed_vmtas_total:
        _notify_main_app_vmtas_changed()

    return {
        "ok": len(pmta_errors) == 0,
        "deleted_db": len(del_ids),
        "deleted_office": deleted_office,
        "removed_vmtas": removed_vmtas_total,
        "pmta_results": pmta_results,
        "pmta_errors": pmta_errors,
        "office_errors": office_errors,
        "error": "; ".join(pmta_errors)[:300] if pmta_errors else "",
    }


def _notify_main_app_vmtas_changed() -> None:
    """Best-effort fast ping to Main App so its Pulse VMTA caches bust immediately (recto-verso sync)."""
    try:
        import hashlib
        import hmac
        import os
        import requests as _req
        from app.config import SOURCE_ENCRYPTION_KEY

        base = os.getenv("MAILFLOW_INTERNAL_URL", "http://mailflow-jm:5000").rstrip("/")
        key_src = str(SOURCE_ENCRYPTION_KEY or "").strip()
        if not key_src:
            return
        sig = hmac.new(key_src.encode("utf-8"), b"pmta-pulse-internal-bridge", hashlib.sha256).hexdigest()
        _req.post(
            f"{base}/api/jm/internal/invalidate-vmtas-cache",
            headers={"X-Internal-Key": sig, "Content-Type": "application/json"},
            json={"source": "pmta_pulse"},
            timeout=2.5,
        )
    except Exception:
        pass


def delete_pulse_vmta_targets(
    vmta_targets: list[dict[str, Any]],
    *,
    delete_from_office: bool = False,
) -> dict[str, Any]:
    """Delete specific deployed Graph/SMTP VMTAs from PowerMTA & office_test_users.

    - Removes ONLY the targeted .conf file(s) (e.g. Graph without touching SMTP, or vice versa).
    - Removes those entries from office_test_users.deployed_servers.
    - If a user's deployed_servers becomes empty (or delete_from_office=True / undeployed user),
      deletes the office_test_users row completely so PMTA Pulse & Main App stay 100% in sync.
    """
    if not vmta_targets:
        return {
            "ok": True, "deleted_db": 0, "updated_db": 0,
            "removed_vmtas": 0, "deleted_office": 0,
            "pmta_results": [], "pmta_errors": [], "office_errors": [],
        }

    full_user_ids: set[int] = set()
    partial_by_uid: dict[int, list[dict[str, Any]]] = {}
    for t in vmta_targets:
        if not isinstance(t, dict):
            continue
        try:
            uid = int(t.get("user_id") or 0)
        except (TypeError, ValueError):
            continue
        if uid <= 0:
            continue
        sid = int(t.get("server_id") or 0) if str(t.get("server_id") or "").isdigit() else 0
        tr = str(t.get("transport") or "").strip().lower()
        vname = str(t.get("vmta_name") or "").strip()
        if delete_from_office or sid <= 0 or tr == "none":
            full_user_ids.add(uid)
        else:
            partial_by_uid.setdefault(uid, []).append({
                "server_id": sid,
                "transport": tr,
                "vmta_name": vname,
            })

    for uid in list(full_user_ids):
        partial_by_uid.pop(uid, None)

    deleted_db = 0
    updated_db = 0
    removed_vmtas = 0
    deleted_office = 0
    pmta_results: list[dict[str, Any]] = []
    pmta_errors: list[str] = []
    office_errors: list[str] = []

    if full_user_ids:
        fres = delete_office_warmup_users(
            user_ids=sorted(full_user_ids),
            delete_from_office=delete_from_office,
        )
        deleted_db += int(fres.get("deleted_db") or 0)
        removed_vmtas += int(fres.get("removed_vmtas") or 0)
        deleted_office += int(fres.get("deleted_office") or 0)
        pmta_results.extend(fres.get("pmta_results") or [])
        pmta_errors.extend(fres.get("pmta_errors") or [])
        office_errors.extend(fres.get("office_errors") or [])

    if partial_by_uid:
        with get_app_conn() as conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute(
                    "SELECT * FROM office_test_users WHERE id = ANY(%s)",
                    (sorted(partial_by_uid.keys()),),
                )
                rows = rows_to_list(cur.fetchall())

        def _entry_matches_target(entry: dict[str, Any], tgt: dict[str, Any]) -> bool:
            esid = int(entry.get("server_id") or 0)
            if esid != int(tgt["server_id"]):
                return False
            evn = str(entry.get("vmta_name") or "").strip().lower()
            tvn = str(tgt.get("vmta_name") or "").strip().lower()
            if tvn and evn and tvn == evn:
                return True
            etr_raw = str(entry.get("transport") or "").strip().lower()
            e_is_g = etr_raw == "graph" or evn.startswith(f"{OFFICE_TEST_VMTA_PREFIX}-g-") or "-g-" in evn
            e_tr = "graph" if e_is_g else "smtp"
            return bool(tgt.get("transport")) and e_tr == tgt["transport"]

        conf_by_srv: dict[int, set[str]] = {}
        plan: list[tuple[int, list[dict[str, Any]], set[int]]] = []
        for r in rows:
            uid = int(r["id"])
            upn = str(r.get("user_principal_name") or "").strip().lower()
            slug_raw = re.sub(r"[^a-z0-9]+", "-", upn).strip("-")
            tgts = partial_by_uid.get(uid) or []
            dep = list(r.get("deployed_servers") or [])
            kept: list[dict[str, Any]] = []
            touched_sids: set[int] = set()
            for d in dep:
                matched = any(_entry_matches_target(d, t) for t in tgts)
                if matched:
                    sid = int(d.get("server_id") or 0)
                    if sid:
                        touched_sids.add(sid)
                        cf = str(d.get("conf_file") or "").strip()
                        vn = str(d.get("vmta_name") or "").strip()
                        if cf:
                            conf_by_srv.setdefault(sid, set()).add(cf)
                        if vn:
                            conf_by_srv.setdefault(sid, set()).add(f"/etc/pmta/vmtas/{vn}.conf")
                else:
                    kept.append(d)
            # Also add slug fallback conf paths strictly for targeted transport(s)
            for t in tgts:
                sid = int(t["server_id"])
                touched_sids.add(sid)
                if t.get("vmta_name"):
                    conf_by_srv.setdefault(sid, set()).add(f"/etc/pmta/vmtas/{t['vmta_name']}.conf")
                elif slug_raw:
                    if t.get("transport") == "graph":
                        conf_by_srv.setdefault(sid, set()).add(f"/etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-g-{slug_raw[:48]}.conf")
                        conf_by_srv.setdefault(sid, set()).add(f"/etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-g-{slug_raw[:56]}.conf")
                    else:
                        conf_by_srv.setdefault(sid, set()).add(f"/etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-{slug_raw[:48]}.conf")
                        conf_by_srv.setdefault(sid, set()).add(f"/etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-{slug_raw[:56]}.conf")
            plan.append((uid, kept, touched_sids))

        all_servers = {int(s["id"]): s for s in list_servers(include_secrets=True)}
        failed_sids: set[int] = set()
        jobs = [(sid, all_servers[sid], sorted(flist)) for sid, flist in conf_by_srv.items() if sid in all_servers and flist]
        if jobs:
            with ThreadPoolExecutor(max_workers=min(8, len(jobs))) as pool:
                fmap = {
                    pool.submit(cleanup_office_test_vmtas_on_server, srv, flist): (sid, srv)
                    for sid, srv, flist in jobs
                }
                for fut in as_completed(fmap):
                    sid, srv = fmap[fut]
                    res = fut.result()
                    pmta_results.append({"server_id": sid, "server_name": srv.get("name", ""), **res})
                    removed_vmtas += int(res.get("removed") or 0)
                    if not res.get("ok"):
                        failed_sids.add(sid)
                        pmta_errors.append(f"{srv.get('name') or sid}: {res.get('message') or 'cleanup failed'}")

        del_uids: list[int] = []
        upd_pairs: list[tuple[list[dict[str, Any]], int]] = []
        for uid, kept, touched_sids in plan:
            if failed_sids and (touched_sids & failed_sids):
                continue
            if not kept:
                del_uids.append(uid)
            else:
                upd_pairs.append((kept, uid))

        if del_uids or upd_pairs:
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    if del_uids:
                        cur.execute("DELETE FROM office_test_users WHERE id = ANY(%s)", (del_uids,))
                        deleted_db += len(del_uids)
                    for kept, uid in upd_pairs:
                        cur.execute(
                            "UPDATE office_test_users SET deployed_servers = %s WHERE id = %s",
                            (psycopg2.extras.Json(kept), uid),
                        )
                        updated_db += 1
            _notify_main_app_vmtas_changed()

    return {
        "ok": len(pmta_errors) == 0,
        "deleted_db": deleted_db,
        "updated_db": updated_db,
        "removed_vmtas": removed_vmtas,
        "deleted_office": deleted_office,
        "pmta_results": pmta_results,
        "pmta_errors": pmta_errors,
        "office_errors": office_errors,
        "error": "; ".join(pmta_errors)[:300] if pmta_errors else "",
    }


def list_account_warmup_senders(
    account_id: int | None = None,
    *,
    domains: list[str] | None = None,
    server_ids: list[int] | None = None,
    include_all_warmup_accounts: bool = False,
) -> list[dict[str, Any]]:
    """List active created warmup SMTP users (with account_id & account_name) for one account or all In-Warmup accounts."""
    sids = [int(x) for x in (server_ids or []) if str(x).isdigit()]
    acc_map = {int(a["id"]): str(a.get("name") or f"Account #{a['id']}") for a in list_office_accounts()}

    target_aids: list[int] = []
    if include_all_warmup_accounts or not account_id:
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT account_id FROM office_warmup_bookmarks WHERE status != 'warmed_up' ORDER BY id ASC"
                )
                target_aids = [int(r[0]) for r in cur.fetchall() if r and r[0]]
        if account_id and int(account_id) not in target_aids:
            target_aids.insert(0, int(account_id))
    else:
        target_aids = [int(account_id)]

    senders: list[dict[str, Any]] = []
    for aid in target_aids:
        aname = acc_map.get(aid, f"Account #{aid}")
        for s in _collect_account_warmup_senders(aid, sids):
            item = dict(s)
            item["account_id"] = aid
            item["account_name"] = aname
            senders.append(item)

    if domains:
        dom_set = {str(d).strip().lower() for d in domains if str(d).strip()}
        if dom_set:
            senders = [s for s in senders if str(s.get("domain") or "").lower() in dom_set]
    return senders


def _resolve_manual_test_rows(
    job_id: str,
    rows: list[dict[str, Any]],
    server_ids: list[int],
    *,
    lookback_minutes: int = 120,
) -> dict[str, Any]:
    """Query live PowerMTA accounting CSVs (d/b/t + archived) and active queue status for manual test rows."""
    server_map = {int(s["id"]): s for s in list_servers(include_secrets=True)}
    sids = {int(x) for x in (server_ids or []) if str(x).isdigit()}
    for r in rows:
        if r.get("server_id") and str(r.get("server_id")).isdigit():
            sids.add(int(r["server_id"]))
        elif r.get("server_name"):
            for sid, srv in server_map.items():
                if str(srv.get("name") or "") == str(r.get("server_name")):
                    sids.add(sid)

    acct: dict[str, dict[str, Any]] = {}
    queues_by_srv: dict[str, dict[tuple[str, str], dict[str, Any]]] = {}
    for sid in sids:
        srv = server_map.get(sid)
        if not srv:
            continue
        acct.update(fetch_pmta_accounting_events(srv, job_ids=[job_id], lookback_minutes=lookback_minutes))
        queues_by_srv[str(srv.get("name") or "")] = fetch_pmta_queue_errors(srv)

    in_queue_count = 0
    for r in rows:
        if int(r.get("rcv") or 0) == 0 and str(r.get("status") or "") == "smtp_rejected":
            r["in_queue"] = False
            continue
        ev = acct.get(str(r.get("env_id") or ""))
        if ev:
            parsed = parse_dsn_diagnostics(ev.get("type", ""), ev.get("bounceCat", ""), ev.get("dsnDiag", ""))
            r["status"] = parsed["status"]
            r["msg"] = parsed.get("bounce_category") or ""
            r["dsn"] = (ev.get("dsnDiag") or "")[:350]
            rtype = str(ev.get("type") or "").lower()
            if rtype == "d":
                r["dlv"] = 1
                r["bnd"] = 0
                r["dfr"] = 0
                r["in_queue"] = False
            elif rtype == "b":
                r["dlv"] = 0
                r["bnd"] = 1
                r["dfr"] = 0
                r["in_queue"] = False
            elif rtype == "t":
                r["dlv"] = 0
                r["bnd"] = 0
                r["dfr"] = 1
                # Also check whether it is still sitting in PowerMTA queue right now
                rcpt = str(r.get("recipient") or "")
                rcpt_dom = rcpt.split("@", 1)[1].lower() if "@" in rcpt else ""
                vmta_low = str(r.get("vmta") or "").lower()
                qinfo = (queues_by_srv.get(str(r.get("server_name") or "")) or {}).get((rcpt_dom, vmta_low))
                r["in_queue"] = bool(qinfo and int(qinfo.get("rcpts") or 0) > 0)
                if r["in_queue"]:
                    in_queue_count += 1
        elif int(r.get("rcv") or 0) == 1:
            rcpt = str(r.get("recipient") or "")
            rcpt_dom = rcpt.split("@", 1)[1].lower() if "@" in rcpt else ""
            vmta_low = str(r.get("vmta") or "").lower()
            qinfo = (queues_by_srv.get(str(r.get("server_name") or "")) or {}).get((rcpt_dom, vmta_low))
            r["dlv"] = 0
            r["bnd"] = 0
            r["dfr"] = 1
            r["status"] = "deferred"
            if qinfo and int(qinfo.get("rcpts") or 0) > 0:
                r["in_queue"] = True
                in_queue_count += 1
                qerr = str(qinfo.get("last_error") or "").strip()
                r["dsn"] = qerr or f"Still in PowerMTA queue ({qinfo['rcpts']} rcpt)"
            else:
                r["in_queue"] = False
                r["dsn"] = "Not in PowerMTA queue — click Refresh Status again in a few seconds (accounting log rotating)"

    return {
        "rows": rows,
        "in_queue_count": in_queue_count,
        "refreshed_at": datetime.now(timezone.utc).strftime("%H:%M:%S UTC"),
    }


def _verify_warmup_test_imap(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Check saved test_mailboxes via IMAP for any warmup test rows and attach Inbox/Spam/SCL."""
    if not rows:
        return rows
    rcpts = sorted({str(r.get("recipient") or "").strip().lower() for r in rows if "@" in str(r.get("recipient") or "")})
    if not rcpts:
        return rows

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT * FROM test_mailboxes
                WHERE LOWER(email) = ANY(%s)
                  AND COALESCE(protocol, 'imap') <> 'none'
                  AND COALESCE(imap_host, '') <> ''
                  AND COALESCE(imap_password_enc, '') <> ''
                """,
                (rcpts,),
            )
            mb_rows = rows_to_list(cur.fetchall())

    if not mb_rows:
        return rows

    mb_by_email = {str(m["email"]).strip().lower(): m for m in mb_rows}
    from app.mailbox_verifier import verify_mailbox_deliveries

    by_mb: dict[str, list[dict[str, Any]]] = {}
    row_by_uid: dict[str, dict[str, Any]] = {}
    for idx, r in enumerate(rows):
        rcpt = str(r.get("recipient") or "").strip().lower()
        if rcpt not in mb_by_email:
            continue
        if r.get("placement") in ("inbox", "spam"):
            continue
        uid = str(r.get("test_uid") or r.get("env_id") or f"WMT-{idx}")
        r["test_uid"] = uid
        row_by_uid[uid] = r
        by_mb.setdefault(rcpt, []).append({
            "test_uid": uid,
            "message_id": str(r.get("message_id") or ""),
            "sent_subject": str(r.get("sent_subject") or ""),
            "smtp_user": str(r.get("sender") or ""),
            "sending_domain": str(r.get("domain") or ""),
            "sending_ip": str(r.get("sending_ip") or ""),
            "destination_email": rcpt,
        })

    for rcpt, targets in by_mb.items():
        mb = mb_by_email.get(rcpt)
        if not mb or not targets:
            continue
        try:
            outcomes = verify_mailbox_deliveries(mb, targets)
        except Exception as exc:
            log.debug("Warmup IMAP verify failed for %s: %s", rcpt, exc)
            continue
        for uid, res in (outcomes or {}).items():
            row = row_by_uid.get(uid)
            if not row:
                continue
            st = str(res.get("status") or "")
            ev = res.get("evidence") or {}
            row["imap_folder"] = str(res.get("folder") or "")
            row["scl"] = ev.get("scl")
            row["spf"] = ev.get("spf") or ""
            row["dkim"] = ev.get("dkim") or ""
            row["dmarc"] = ev.get("dmarc") or ""
            if st == "delivered_inbox":
                row["placement"] = "inbox"
                row["status"] = "delivered_inbox"
                row["dlv"] = 1
                row["bnd"] = 0
                row["dfr"] = 0
            elif st == "delivered_spam":
                row["placement"] = "spam"
                row["status"] = "delivered_spam"
                row["dlv"] = 1
                row["bnd"] = 0
                row["dfr"] = 0
            elif st == "delivered_unknown":
                row["placement"] = "unknown"
                row["status"] = "delivered_unknown"
                row["dlv"] = 1
    return rows


def refresh_manual_warmup_test(job_id: str, server_ids: list[int], rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Re-check PowerMTA live logs, archived logs, queue status, AND IMAP Inbox/Spam placement."""
    jid = str(job_id or "").strip()
    if not jid:
        raise ValueError("Missing test job_id to refresh.")
    clean_rows = [dict(r) for r in (rows or []) if isinstance(r, dict)]
    if not clean_rows:
        raise ValueError("No test rows to refresh.")
    resolved = _resolve_manual_test_rows(jid, clean_rows, server_ids or [], lookback_minutes=180)
    resolved["rows"] = _verify_warmup_test_imap(resolved["rows"])
    return {
        "ok": True,
        "job_id": jid,
        "server_ids": [int(x) for x in (server_ids or []) if str(x).isdigit()],
        "results": resolved["rows"],
        "in_queue_count": resolved["in_queue_count"],
        "refreshed_at": resolved["refreshed_at"],
    }


def refresh_warmup_drop_log(log_id: int) -> dict[str, Any]:
    """Re-poll PowerMTA logs & queue for a manual warmup drop log and update its delivered/bounced stats."""
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_warmup_logs WHERE id = %s", (int(log_id),))
            wlog = row_to_dict(cur.fetchone())
    if not wlog:
        raise ValueError("Warmup drop log not found")

    pmta_job_id = f"wm_{wlog['bookmark_id']}_{wlog['id']}"
    items = [dict(x) for x in (wlog.get("details_json") or []) if isinstance(x, dict)]
    server_map = {int(s["id"]): s for s in list_servers(include_secrets=True)}
    name_to_srv = {str(s.get("name") or ""): s for s in server_map.values()}
    used_srvs = {
        int(name_to_srv[str(it.get("server_name") or "")]["id"])
        for it in items
        if str(it.get("server_name") or "") in name_to_srv
    } or set(server_map.keys())

    acct_all: dict[str, dict[str, Any]] = {}
    for sid in used_srvs:
        srv = server_map.get(sid)
        if srv:
            acct_all.update(fetch_pmta_accounting_events(srv, job_ids=[pmta_job_id], lookback_minutes=24 * 60))

    smtp_accepted = 0
    bounced = 0
    for it in items:
        ev = acct_all.get(str(it.get("env_id") or ""))
        if ev:
            parsed = parse_dsn_diagnostics(ev.get("type", ""), ev.get("bounceCat", ""), ev.get("dsnDiag", ""))
            it["status"] = parsed["status"]
            it["dsn"] = (ev.get("dsnDiag") or "")[:300]
        if it.get("status") in ("smtp_accepted", "delivered_inbox", "delivered_spam", "delivered_unknown"):
            smtp_accepted += 1
        elif it.get("status") in ("hard_bounce", "soft_bounce", "blocked", "policy_rejected", "smtp_rejected"):
            bounced += 1

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                UPDATE office_warmup_logs
                SET smtp_accepted_count = %s,
                    bounced_count = %s,
                    details_json = %s
                WHERE id = %s
                RETURNING *
                """,
                (smtp_accepted, bounced, psycopg2.extras.Json(items[:300]), int(log_id)),
            )
            updated = row_to_dict(cur.fetchone())
    return {"ok": True, "log": updated}


def run_manual_warmup_test(data: dict[str, Any]) -> dict[str, Any]:
    """Send a pre-warmup inbox test (1 user, multiple checked users, 1/domain, or all created users) without requiring domain re-selection."""
    account_id = int(data.get("account_id") or 0)
    scope = str(data.get("sender_scope") or "account").strip().lower()
    include_all_warmup = scope == "all_warmup"
    if not account_id and not include_all_warmup:
        raise ValueError("Choose an Office account in warmup.")
    raw_emails = data.get("test_emails") or ""
    if isinstance(raw_emails, str):
        rcpts = [x.strip().lower() for x in re.split(r"[\r\n,;\s]+", raw_emails) if "@" in x]
    else:
        rcpts = [str(x).strip().lower() for x in raw_emails if "@" in str(x)]
    raw_mb_ids = [int(x) for x in (data.get("mailbox_ids") or []) if str(x).isdigit()]
    if raw_mb_ids:
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT LOWER(email) FROM test_mailboxes WHERE id = ANY(%s)", (raw_mb_ids,))
                for (em,) in cur.fetchall() or []:
                    if em and em not in rcpts:
                        rcpts.append(str(em).strip().lower())
    rcpts = list(dict.fromkeys(rcpts))
    if not rcpts:
        raise ValueError("Select at least one saved test mailbox or enter a test email address.")

    test_user_mode = str(data.get("test_user_mode") or "single").strip().lower()
    selected_smtp_user = str(data.get("selected_smtp_user") or "").strip().lower()
    selected_vmta_key = str(data.get("selected_sender_key") or "").strip().lower()
    raw_keys = data.get("selected_sender_keys") or []
    selected_keys = {str(k).strip().lower() for k in raw_keys if str(k).strip()}
    if selected_vmta_key:
        selected_keys.add(selected_vmta_key)

    domains = [str(d).strip().lower() for d in (data.get("domains") or []) if str(d).strip()]
    server_ids = [int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()]
    reuse_existing = bool(data.get("reuse_existing", True))

    created_cnt = 0
    # Pull all already-created active warmup SMTP users (NEVER require checking domains if users already exist!)
    existing_all = list_account_warmup_senders(
        account_id or None,
        domains=None,
        server_ids=server_ids or None,
        include_all_warmup_accounts=include_all_warmup,
    )
    # If not filtering by server_ids found nothing (e.g. user unchecked a server that holds the selected sender), fallback to all servers
    if not existing_all and selected_keys:
        existing_all = list_account_warmup_senders(
            account_id or None,
            domains=None,
            server_ids=None,
            include_all_warmup_accounts=True,
        )

    senders_to_test: list[dict[str, Any]] = []
    all_senders = existing_all

    if selected_keys:
        senders_to_test = [
            s for s in existing_all
            if f"{s['server_id']}|{str(s['smtp_user']).lower()}" in selected_keys
            or str(s["smtp_user"]).lower() in selected_keys
        ]
    elif selected_smtp_user:
        senders_to_test = [s for s in existing_all if str(s["smtp_user"]).lower() == selected_smtp_user]

    if not senders_to_test:
        if test_user_mode == "multi":
            raise ValueError("Select at least one created SMTP user to test.")
        if existing_all:
            if test_user_mode == "single":
                senders_to_test = [existing_all[0]]
            elif test_user_mode == "one_per_domain":
                seen_dom: set[str] = set()
                for s in existing_all:
                    d = str(s.get("domain") or "").lower()
                    if d not in seen_dom:
                        seen_dom.add(d)
                        senders_to_test.append(s)
            else:
                senders_to_test = list(existing_all)
        else:
            # Zero created users exist yet -> create them on checked domain(s)
            if not domains:
                raise ValueError("No created SMTP users found yet. Check domain(s) in section 2 and click '+ Create Users & Add to Server(s)' first.")
            all_senders, created_cnt = _ensure_manual_warmup_senders(
                account_id=account_id,
                domains=domains,
                users_per_domain=int(data.get("users_per_domain") or 1),
                server_ids=server_ids,
                distribute_mode=str(data.get("distribute_mode") or "replicate"),
                reuse_existing=reuse_existing,
            )
            if test_user_mode == "single":
                senders_to_test = [all_senders[0]]
            elif test_user_mode == "one_per_domain":
                seen_dom = set()
                for s in all_senders:
                    d = str(s.get("domain") or "").lower()
                    if d not in seen_dom:
                        seen_dom.add(d)
                        senders_to_test.append(s)
            else:
                senders_to_test = list(all_senders)

    server_map = {int(s["id"]): s for s in list_servers(include_secrets=True)}
    job_id = f"wmtest_{account_id}_{int(time.time())}"
    hdr = str(data.get("header_format") or "").strip() or (
        "From: [from_name] <[custom_domain]>\n"
        "To: <[email]>\n"
        "Subject: [subject]\n"
        "Date: [mail_date]\n"
        "MIME-Version: 1.0\n"
        'Content-Type: text/plain; charset="UTF-8"'
    )
    from_name = str(data.get("from_name") or "").strip()
    subject = str(data.get("subject") or "Warmup Inbox Test [un_4]").strip()
    body_mode = str(data.get("body_mode") or "text").strip().lower()
    body_text = str(data.get("body") or "Hello,\n\nPre-warmup inbox test.\n\nBest regards,")

    rows = []
    used_servers: set[int] = set()
    idx = 0
    for sender in senders_to_test:
        srv = server_map.get(int(sender["server_id"]))
        if not srv:
            continue
        for rcpt in rcpts:
            idx += 1
            uid = f"WMT-{account_id}-{idx:03d}"
            env_id = f"wmte_{account_id}_{int(time.time())}_{idx}"
            item_stub = {
                "test_uid": uid,
                "run_id": 0,
                "server_name": srv.get("name", ""),
                "sending_ip": sender.get("sending_ip") or srv.get("main_ip", ""),
                "vmta_name": sender["vmta_name"],
                "vmta_type": "office",
                "rdns": sender["vmta_name"],
                "sending_domain": sender["domain"],
                "smtp_user": sender["smtp_user"],
                "destination_email": rcpt,
                "pmta_job_id": job_id,
                "pmta_env_id": env_id,
            }
            fname = from_name or sender["smtp_user"].split("@")[0].replace(".", " ").title()
            mail_from, helo, msg_id, raw_msg = build_test_message(
                item_stub,
                {
                    "from_name": fname,
                    "from_email": sender["smtp_user"],
                    "header_format": hdr,
                    "subject": subject,
                    "body_mode": body_mode,
                    "body_raw": body_text,
                    "body_text": body_text,
                    "body_html": body_text,
                },
            )
            res = inject_test_email(srv, mail_from=mail_from, rcpt_to=rcpt, helo=helo, raw_message=raw_msg)
            used_servers.add(int(srv["id"]))
            subj_match = re.search(r"(?im)^subject:\s*(.+)$", raw_msg)
            sent_subj = subj_match.group(1).strip() if subj_match else subject
            rows.append({
                "test_uid": uid,
                "message_id": msg_id or "",
                "sent_subject": sent_subj,
                "sending_ip": item_stub["sending_ip"],
                "env_id": env_id,
                "server_id": int(srv["id"]),
                "server_name": srv.get("name", ""),
                "sender": sender["smtp_user"],
                "domain": sender["domain"],
                "vmta": sender["vmta_name"],
                "recipient": rcpt,
                "rcv": 1 if res.get("ok") else 0,
                "dlv": 0,
                "bnd": 0 if res.get("ok") else 1,
                "dfr": 0,
                "in_queue": False,
                "placement": "",
                "imap_folder": "",
                "scl": None,
                "status": "running" if res.get("ok") else "smtp_rejected",
                "msg": "",
                "dsn": "" if res.get("ok") else str(res.get("response") or "")[:300],
            })

    # Poll live PowerMTA accounting CSVs (d-*.csv, b-*.csv, t-*.csv + archived) & queues, then IMAP Inbox/Spam:
    resolved = {"rows": rows, "in_queue_count": 0, "refreshed_at": datetime.now(timezone.utc).strftime("%H:%M:%S UTC")}
    if used_servers and any(r["rcv"] == 1 for r in rows):
        time.sleep(6)
        resolved = _resolve_manual_test_rows(job_id, rows, list(used_servers), lookback_minutes=30)
        if any(r["rcv"] == 1 and r["dlv"] == 0 and r["bnd"] == 0 for r in resolved["rows"]):
            time.sleep(6)
            resolved = _resolve_manual_test_rows(job_id, resolved["rows"], list(used_servers), lookback_minutes=30)
        resolved["rows"] = _verify_warmup_test_imap(resolved["rows"])
        if any(r["rcv"] == 1 and not r.get("placement") and r["bnd"] == 0 for r in resolved["rows"]):
            time.sleep(6)
            resolved["rows"] = _verify_warmup_test_imap(resolved["rows"])

    return {
        "ok": True,
        "job_id": job_id,
        "server_ids": sorted(used_servers),
        "users_created": created_cnt,
        "senders_used": len(senders_to_test),
        "available_senders": all_senders,
        "in_queue_count": resolved["in_queue_count"],
        "refreshed_at": resolved["refreshed_at"],
        "results": resolved["rows"],
    }


def run_manual_warmup_drop(data: dict[str, Any]) -> dict[str, Any]:
    """Push a manual warmup drop for the chosen account, domains, users/domain, server(s), uploaded list, and exact email count."""
    account_id = int(data.get("account_id") or 0)
    if not account_id:
        raise ValueError("Choose an Office account in warmup.")
    list_id = int(data.get("warmup_list_id") or 0)
    if not list_id:
        raise ValueError("Choose an uploaded warmup email list to send to.")

    email_count = max(1, min(int(data.get("email_count") or 10), 50000))
    start_offset = max(0, int(data.get("start_offset") or 0))
    delay_sec = max(0.0, min(float(data.get("delay_seconds") or 0.5), 30.0))

    # Ensure account has a bookmark record (status='active' / in warmup)
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM office_warmup_bookmarks WHERE account_id = %s", (account_id,))
            bm = row_to_dict(cur.fetchone())
            if not bm:
                bm = set_office_warmup_label(account_id, "in_warmup")["bookmark"]
            cur.execute("SELECT id, name, email_count, last_offset FROM office_warmup_lists WHERE id = %s", (list_id,))
            wlist = row_to_dict(cur.fetchone())
            if not wlist:
                raise ValueError("Selected warmup email list not found.")
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM office_warmup_list_emails WHERE list_id = %s AND active = TRUE",
                (list_id,),
            )
            total_in_list = int((cur.fetchone() or {}).get("cnt") or 0)
            if total_in_list <= 0:
                raise ValueError("The selected warmup email list has no email addresses.")
            if start_offset >= total_in_list:
                raise ValueError(
                    f"Start offset #{start_offset} is past the end of '{wlist.get('name')}' ({total_in_list} emails total)."
                )
            cur.execute(
                """
                SELECT email, provider
                FROM office_warmup_list_emails
                WHERE list_id = %s AND active = TRUE
                ORDER BY id ASC
                OFFSET %s LIMIT %s
                """,
                (list_id, start_offset, email_count),
            )
            recipients = rows_to_list(cur.fetchall())

    if not recipients:
        raise ValueError("No emails available at the chosen start offset.")
    actual_target = len(recipients)
    end_offset = start_offset + actual_target - 1
    next_offset = start_offset + actual_target

    raw_sel_keys = data.get("selected_sender_keys") or []
    sel_keys = {str(k).strip().lower() for k in raw_sel_keys if str(k).strip()}
    raw_sel_uids = [int(x) for x in (data.get("selected_user_ids") or []) if str(x).isdigit()]
    server_ids = [int(x) for x in (data.get("server_ids") or []) if str(x).isdigit()]
    domains = [str(d).strip().lower() for d in (data.get("domains") or []) if str(d).strip()]

    created_cnt = 0
    existing_all = list_account_warmup_senders(
        account_id,
        domains=None,
        server_ids=server_ids or None,
        include_all_warmup_accounts=bool(sel_keys),
    )

    senders: list[dict[str, Any]] = []
    if sel_keys:
        senders = [
            s for s in existing_all
            if f"{s['server_id']}|{str(s['smtp_user']).lower()}" in sel_keys
            or str(s["smtp_user"]).lower() in sel_keys
        ]
    elif raw_sel_uids:
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT LOWER(user_principal_name) FROM office_test_users WHERE id = ANY(%s)", (raw_sel_uids,))
                upn_set = {str(r[0]) for r in cur.fetchall() if r and r[0]}
        senders = [s for s in existing_all if str(s.get("smtp_user") or "").lower() in upn_set]

    if not senders and existing_all:
        # Use existing created users on this account directly without requiring re-selecting domains!
        if domains:
            dom_set = set(domains)
            dom_matched = [s for s in existing_all if str(s.get("domain") or "").lower() in dom_set]
            senders = dom_matched or existing_all
        else:
            senders = existing_all

    if not senders:
        if not domains:
            raise ValueError("No created SMTP users found on this account yet. Check domain(s) in section 2 and click '+ Create Users & Add to Server(s)' first.")
        senders, created_cnt = _ensure_manual_warmup_senders(
            account_id=account_id,
            domains=domains,
            users_per_domain=int(data.get("users_per_domain") or 1),
            server_ids=server_ids,
            distribute_mode=str(data.get("distribute_mode") or "replicate"),
            reuse_existing=bool(data.get("reuse_existing", True)),
        )

    bookmark_id = int(bm["id"])
    next_day = int(bm.get("current_day") or 0) + 1
    hdr = str(data.get("header_format") or "").strip() or (
        "From: [from_name] <[custom_domain]>\n"
        "To: <[email]>\n"
        "Subject: [subject]\n"
        "Date: [mail_date]\n"
        "MIME-Version: 1.0\n"
        'Content-Type: text/plain; charset="UTF-8"'
    )
    from_name = str(data.get("from_name") or "").strip()
    subject = str(data.get("subject") or "Quick update [un_4]").strip()
    body_mode = str(data.get("body_mode") or "text").strip().lower()
    body_text = str(data.get("body") or "Hello,\n\nSharing a brief update.\n\nBest regards,")

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO office_warmup_logs (
                    bookmark_id, account_id, warmup_day, run_date,
                    server_name, senders_used, target_volume, status, started_at
                ) VALUES (%s, %s, %s, CURRENT_DATE, %s, %s, %s, 'running', NOW())
                RETURNING *
                """,
                (
                    bookmark_id,
                    account_id,
                    next_day,
                    f"{str(wlist.get('name') or '')[:140]} [#{start_offset}→{end_offset}]"[:200],
                    len(senders),
                    actual_target,
                ),
            )
            wlog = row_to_dict(cur.fetchone())

    wlog_id = int(wlog["id"])
    pmta_job_id = f"wm_{bookmark_id}_{wlog_id}"
    server_map = {int(s["id"]): s for s in list_servers(include_secrets=True)}

    sent_items = []
    sent_count = 0
    error_count = 0
    used_servers: set[int] = set()

    for idx, rcpt in enumerate(recipients):
        sender = senders[idx % len(senders)]
        srv = server_map.get(int(sender["server_id"]))
        if not srv:
            error_count += 1
            continue

        uid = f"WM-{wlog_id}-{idx + 1:03d}"
        env_id = f"wenv_{wlog_id}_{idx + 1}"
        item_stub = {
            "test_uid": uid,
            "run_id": wlog_id,
            "server_name": srv.get("name", ""),
            "sending_ip": sender.get("sending_ip") or srv.get("main_ip", ""),
            "vmta_name": sender["vmta_name"],
            "vmta_type": "office",
            "rdns": sender["vmta_name"],
            "sending_domain": sender["domain"],
            "smtp_user": sender["smtp_user"],
            "destination_email": rcpt["email"],
            "pmta_job_id": pmta_job_id,
            "pmta_env_id": env_id,
        }
        fname = from_name or sender["smtp_user"].split("@")[0].replace(".", " ").title()
        mail_from, helo, _mid, raw_msg = build_test_message(
            item_stub,
            {
                "from_name": fname,
                "from_email": sender["smtp_user"],
                "header_format": hdr,
                "subject": subject,
                "body_mode": body_mode,
                "body_raw": body_text,
                "body_text": body_text,
                "body_html": body_text,
            },
        )
        res = inject_test_email(srv, mail_from=mail_from, rcpt_to=rcpt["email"], helo=helo, raw_message=raw_msg)
        used_servers.add(int(srv["id"]))
        if res.get("ok"):
            sent_count += 1
            sent_items.append({
                "env_id": env_id,
                "server_name": srv.get("name", ""),
                "sender": sender["smtp_user"],
                "recipient": rcpt["email"],
                "status": "queued_pmta",
                "dsn": "",
            })
        else:
            error_count += 1
            sent_items.append({
                "env_id": env_id,
                "server_name": srv.get("name", ""),
                "sender": sender["smtp_user"],
                "recipient": rcpt["email"],
                "status": "smtp_rejected",
                "dsn": str(res.get("response") or "")[:240],
            })
        if delay_sec > 0 and idx + 1 < actual_target:
            time.sleep(delay_sec)

    # Wait briefly & collect real PowerMTA accounting outcomes
    time.sleep(10)
    smtp_accepted = 0
    bounced = 0
    acct_all: dict[str, dict[str, Any]] = {}
    for sid in used_servers:
        srv = server_map.get(sid)
        if srv:
            acct_all.update(fetch_pmta_accounting_events(srv, job_ids=[pmta_job_id], lookback_minutes=30))

    for it in sent_items:
        ev = acct_all.get(it["env_id"])
        if ev:
            parsed = parse_dsn_diagnostics(ev.get("type", ""), ev.get("bounceCat", ""), ev.get("dsnDiag", ""))
            it["status"] = parsed["status"]
            it["dsn"] = (ev.get("dsnDiag") or "")[:300]
            if ev.get("type") == "d":
                smtp_accepted += 1
            elif ev.get("type") == "b":
                bounced += 1
        elif it["status"] == "queued_pmta":
            it["status"] = "deferred"
            it["dsn"] = "Queued in PowerMTA, awaiting remote MX delivery"

    final_status = "completed" if sent_count > 0 else "failed"
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                UPDATE office_warmup_logs
                SET sent_count = %s,
                    smtp_accepted_count = %s,
                    bounced_count = %s,
                    error_count = %s,
                    status = %s,
                    details_json = %s,
                    finished_at = NOW()
                WHERE id = %s
                RETURNING *
                """,
                (
                    sent_count,
                    smtp_accepted,
                    bounced,
                    error_count,
                    final_status,
                    psycopg2.extras.Json(sent_items[:300]),
                    wlog_id,
                ),
            )
            updated_log = row_to_dict(cur.fetchone())
            cur.execute(
                """
                UPDATE office_warmup_bookmarks
                SET current_day = %s,
                    warmup_list_id = %s,
                    last_run_date = CURRENT_DATE,
                    last_run_status = %s,
                    from_name = %s,
                    subject_template = %s,
                    header_format = %s,
                    body_mode = %s,
                    body_template = %s,
                    updated_at = NOW()
                WHERE id = %s
                """,
                (
                    next_day,
                    list_id,
                    final_status,
                    from_name[:200],
                    subject[:500],
                    hdr[:6000],
                    body_mode[:30],
                    body_text[:12000],
                    bookmark_id,
                ),
            )
            cur.execute(
                "UPDATE office_warmup_lists SET last_offset = %s WHERE id = %s",
                (next_offset, list_id),
            )

    return {
        "ok": True,
        "users_created": created_cnt,
        "start_offset": start_offset,
        "end_offset": end_offset,
        "next_offset": next_offset,
        "list_total": total_in_list,
        "log": updated_log,
    }
