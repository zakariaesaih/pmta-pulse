"""PowerMTA SSH, local SMTP injection, accounting CSV collector, and isolated Office VMTA helper."""

from __future__ import annotations

import base64
import io
import json
import logging
import os
import re
import tarfile
import threading
import time
from typing import Any

import paramiko

from app.config import OFFICE_TEST_VMTA_PREFIX, PMTA_LOCAL_SMTP_PORT
from app.security import decrypt_source_secret, mask_secret_in_text

log = logging.getLogger(__name__)

# Maps server_id -> (client, created_at, last_used_at)
_ssh_pool: dict[int, tuple[paramiko.SSHClient, float, float]] = {}
_ssh_lock = threading.Lock()
_ssh_server_locks: dict[int, threading.Lock] = {}
_ssh_reaper_started = False
_SSH_TTL = 75.0
_SSH_IDLE_EVICT = 120.0


def _get_server_lock(sid: int) -> threading.Lock:
    with _ssh_lock:
        lk = _ssh_server_locks.get(sid)
        if lk is None:
            lk = threading.Lock()
            _ssh_server_locks[sid] = lk
        return lk


def _ensure_ssh_reaper() -> None:
    global _ssh_reaper_started
    if _ssh_reaper_started:
        return
    with _ssh_lock:
        if _ssh_reaper_started:
            return
        _ssh_reaper_started = True

        def _reap_loop() -> None:
            while True:
                time.sleep(30.0)
                now = time.time()
                stale: list[paramiko.SSHClient] = []
                with _ssh_lock:
                    for sid in list(_ssh_pool.keys()):
                        client, _created, last_used = _ssh_pool[sid]
                        if now - last_used >= _SSH_IDLE_EVICT:
                            _ssh_pool.pop(sid, None)
                            stale.append(client)
                for cli in stale:
                    try:
                        cli.close()
                    except Exception:
                        pass

        threading.Thread(target=_reap_loop, name="pmta-ssh-reaper", daemon=True).start()


def _connect_ssh(server: dict[str, Any]) -> paramiko.SSHClient:
    password = decrypt_source_secret(server.get("ssh_password_enc") or "")
    if not password:
        raise ValueError(f"SSH credentials unavailable for server {server.get('name')}")
    host = str(server.get("main_ip") or server.get("host") or "").strip()
    port = int(server.get("ssh_port") or 22)
    user = str(server.get("ssh_user") or "root").strip()

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(
        hostname=host,
        port=port,
        username=user,
        password=password,
        timeout=15,
        banner_timeout=15,
        auth_timeout=15,
        look_for_keys=False,
        allow_agent=False,
    )
    transport = client.get_transport()
    if transport:
        transport.set_keepalive(30)
    return client


def _client_alive(client: paramiko.SSHClient) -> bool:
    try:
        t = client.get_transport()
        if t is None or not t.is_active():
            return False
        ch = t.open_session()
        ch.close()
        return True
    except Exception:
        return False


def get_ssh_client(server: dict[str, Any]) -> paramiko.SSHClient:
    _ensure_ssh_reaper()
    sid = int(server["id"])
    now = time.time()
    # Fast path under global lock
    with _ssh_lock:
        entry = _ssh_pool.get(sid)
        if entry:
            client, created, _last_used = entry
            if now - created < _SSH_TTL and _client_alive(client):
                _ssh_pool[sid] = (client, created, now)
                return client

    # Serialize reconnect per server so concurrent threads never leak duplicate SSH sessions
    with _get_server_lock(sid):
        now = time.time()
        old_to_close: paramiko.SSHClient | None = None
        with _ssh_lock:
            entry = _ssh_pool.get(sid)
            if entry:
                client, created, _last_used = entry
                if now - created < _SSH_TTL and _client_alive(client):
                    _ssh_pool[sid] = (client, created, now)
                    return client
                _ssh_pool.pop(sid, None)
                old_to_close = client
        if old_to_close is not None:
            try:
                old_to_close.close()
            except Exception:
                pass

        client = _connect_ssh(server)
        replaced: paramiko.SSHClient | None = None
        ts = time.time()
        with _ssh_lock:
            prev = _ssh_pool.get(sid)
            if prev is not None:
                replaced = prev[0]
            _ssh_pool[sid] = (client, ts, ts)
        if replaced is not None and replaced is not client:
            try:
                replaced.close()
            except Exception:
                pass
        return client


def discard_ssh_client(server_id: int) -> None:
    with _ssh_lock:
        entry = _ssh_pool.pop(int(server_id), None)
    if entry:
        try:
            entry[0].close()
        except Exception:
            pass


def run_ssh(client: paramiko.SSHClient, command: str, timeout: int = 30) -> tuple[int, str]:
    stdin, stdout, stderr = client.exec_command(command, timeout=timeout)
    chan = stdout.channel
    try:
        chan.settimeout(timeout)
    except Exception:
        pass
    out = stdout.read().decode("utf-8", errors="replace")
    err = stderr.read().decode("utf-8", errors="replace")
    code = chan.recv_exit_status()
    combined = (out + ("\n" + err if err.strip() else "")).strip()
    return code, combined


def run_python_stdin(client: paramiko.SSHClient, script: str, timeout: int = 45) -> tuple[int, str]:
    stdin, stdout, stderr = client.exec_command("python3 -", timeout=timeout)
    chan = stdout.channel
    try:
        chan.settimeout(timeout)
    except Exception:
        pass
    body = script if script.endswith("\n") else script + "\n"
    stdin.write(body)
    stdin.flush()
    stdin.channel.shutdown_write()
    out = stdout.read().decode("utf-8", errors="replace")
    err = stderr.read().decode("utf-8", errors="replace")
    code = chan.recv_exit_status()
    combined = (out + ("\n" + err if err.strip() else "")).strip()
    return code, combined


def check_pmta_health(server: dict[str, Any]) -> dict[str, Any]:
    """Read-only health probe of a PowerMTA server over SSH."""
    started = time.time()
    try:
        client = get_ssh_client(server)
        cmd = (
            "ss -tlnp 2>/dev/null | grep -E ':2525|:2345' | head -5; "
            "echo '===PMTA_STATUS==='; "
            "pmta show status 2>/dev/null | head -25"
        )
        code, out = run_ssh(client, cmd, timeout=15)
        latency_ms = int((time.time() - started) * 1000)
        smtp_up = ":2525" in out
        return {
            "ok": smtp_up or ("Version" in out),
            "smtp_listener_up": smtp_up,
            "latency_ms": latency_ms,
            "raw": out[:1200],
        }
    except Exception as exc:
        discard_ssh_client(int(server["id"]))
        return {
            "ok": False,
            "smtp_listener_up": False,
            "latency_ms": int((time.time() - started) * 1000),
            "error": str(exc)[:300],
        }


def inject_test_email(
    server: dict[str, Any],
    *,
    mail_from: str,
    rcpt_to: str,
    helo: str,
    raw_message: str,
    smtp_port: int = PMTA_LOCAL_SMTP_PORT,
) -> dict[str, Any]:
    """Inject a single tagged test email into PowerMTA on 127.0.0.1:2525 and return full SMTP trace."""
    payload = {
        "mf": mail_from,
        "rc": rcpt_to,
        "helo": helo or "localhost",
        "raw": raw_message,
        "port": int(smtp_port or 2525),
    }
    blob = base64.b64encode(json.dumps(payload).encode("utf-8")).decode("ascii")
    script = f"""import base64, json, socket, sys
p = json.loads(base64.b64decode({blob!r}).decode('utf-8'))
trace = []
res = {{'ok': False, 'stage': 'connect', 'code': '', 'response': '', 'trace': ''}}
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.settimeout(12)
def recv_resp():
    chunks = []
    while True:
        data = s.recv(8192)
        if not data:
            break
        text = data.decode('utf-8', errors='replace')
        chunks.append(text)
        lines = ''.join(chunks).splitlines()
        if lines and len(lines[-1]) >= 4 and lines[-1][:3].isdigit() and lines[-1][3] == ' ':
            break
        if len(''.join(chunks)) > 16384:
            break
    return ''.join(chunks).strip()
def talk(cmd):
    trace.append('C: ' + cmd)
    s.sendall((cmd + '\\r\\n').encode('utf-8'))
    r = recv_resp()
    trace.append('S: ' + r)
    return r
try:
    s.connect(('127.0.0.1', int(p['port'])))
    banner = recv_resp()
    trace.append('S: ' + banner)
    if not banner.startswith('220'):
        res.update(stage='banner', code=banner[:3], response=banner)
    else:
        r = talk('HELO ' + p['helo'])
        if not r.startswith('250'):
            res.update(stage='helo', code=r[:3], response=r)
        else:
            r = talk('MAIL FROM:<' + p['mf'] + '>')
            if not r.startswith('250'):
                res.update(stage='mail_from', code=r[:3], response=r)
            else:
                r = talk('RCPT TO:<' + p['rc'] + '>')
                if not r.startswith('250'):
                    res.update(stage='rcpt_to', code=r[:3], response=r)
                else:
                    r = talk('DATA')
                    if not r.startswith('354'):
                        res.update(stage='data', code=r[:3], response=r)
                    else:
                        msg = p['raw'].replace('\\r\\n', '\\n').replace('\\r', '\\n')
                        out_lines = []
                        for line in msg.split('\\n'):
                            if line.startswith('.'):
                                line = '.' + line
                            out_lines.append(line)
                        s.sendall(('\\r\\n'.join(out_lines) + '\\r\\n.\\r\\n').encode('utf-8', errors='replace'))
                        final = recv_resp()
                        trace.append('S: ' + final)
                        res.update(
                            ok=final.startswith('250'),
                            stage='data_end',
                            code=final[:3],
                            response=final,
                        )
    try:
        talk('QUIT')
    except Exception:
        pass
except socket.timeout as exc:
    res.update(stage='timeout', code='', response='SMTP socket timeout: ' + str(exc))
except Exception as exc:
    res.update(stage='connect', code='', response=str(exc))
finally:
    try:
        s.close()
    except Exception:
        pass
res['trace'] = '\\n'.join(trace)
print(json.dumps(res))
"""
    try:
        client = get_ssh_client(server)
        code, out = run_python_stdin(client, script, timeout=30)
    except Exception as exc:
        discard_ssh_client(int(server["id"]))
        err_msg = str(exc)[:300]
        low = err_msg.lower()
        stage = "auth" if "authentication" in low else ("timeout" if "timed out" in low or "timeout" in low else "ssh_connect")
        return {
            "ok": False,
            "stage": stage,
            "code": "",
            "response": f"SSH connection error: {err_msg}",
            "trace": f"SSH error to {server.get('main_ip') or server.get('host')}: {err_msg}",
        }

    for line in reversed((out or "").splitlines()):
        line = line.strip()
        if line.startswith("{") and line.endswith("}"):
            try:
                return json.loads(line)
            except Exception:
                pass
    return {
        "ok": False,
        "stage": "ssh_exec",
        "code": "",
        "response": (out or f"Exit code {code}")[:400],
        "trace": (out or "")[:1500],
    }


def fetch_pmta_accounting_events(
    server: dict[str, Any],
    *,
    job_ids: list[str],
    lookback_minutes: int = 30,
) -> dict[str, dict[str, Any]]:
    """Read PowerMTA accounting CSVs (d.csv, b.csv, t.csv + archived/) for given jobIds.

    Returns dict keyed by envId -> best outcome record (delivery/bounce/transient).
    Strictly read-only on PowerMTA!
    """
    if not job_ids:
        return {}
    req = {
        "job_ids": list(set(job_ids)),
        "cutoff": time.time() - max(5, int(lookback_minutes)) * 60,
    }
    blob = base64.b64encode(json.dumps(req).encode("utf-8")).decode("ascii")
    script = f"""import base64, csv, glob, json, os
cfg = json.loads(base64.b64decode({blob!r}).decode('utf-8'))
wanted = set(cfg['job_ids'])
cutoff = float(cfg['cutoff'])

patterns = [
    ('/etc/pmta/delivered/d.csv', 'd'),
    ('/etc/pmta/delivered/d-*.csv', 'd'),
    ('/etc/pmta/delivered/archived/d-*.csv', 'd'),
    ('/etc/pmta/bounces/b.csv', 'b'),
    ('/etc/pmta/bounces/b-*.csv', 'b'),
    ('/etc/pmta/bounces/archived/b-*.csv', 'b'),
    ('/etc/pmta/deffered/t.csv', 't'),
    ('/etc/pmta/deffered/t-*.csv', 't'),
    ('/etc/pmta/deffered/archived/t-*.csv', 't'),
    ('/var/log/pmta/acct-*.csv', ''),
    ('/var/log/pmta/acct/*.csv', ''),
]

files = []
for pat, default_type in patterns:
    for path in glob.glob(pat):
        try:
            st = os.stat(path)
            if st.st_mtime >= cutoff or path.endswith(('/d.csv', '/b.csv', '/t.csv')):
                files.append((st.st_mtime, path, default_type))
        except OSError:
            continue

files.sort(key=lambda x: x[0])
results = {{}}
prio = {{'t': 1, 'd': 2, 'b': 3}}

for _mt, path, default_type in files:
    try:
        fh = open(path, 'r', encoding='utf-8', errors='replace', newline='')
    except OSError:
        continue
    with fh:
        reader = csv.DictReader(fh)
        if not reader.fieldnames:
            continue
        for row in reader:
            jid = (row.get('jobId') or '').strip()
            if jid not in wanted:
                continue
            eid = (row.get('envId') or '').strip()
            if not eid:
                continue
            rtype = (row.get('type') or default_type or '').strip().lower()
            prev = results.get(eid)
            # Prefer final states (b or d) over transient (t), and newer records if same priority
            if prev and prio.get(rtype, 0) < prio.get(prev.get('type', ''), 0):
                continue
            results[eid] = {{
                'type': rtype,
                'bounceCat': (row.get('bounceCat') or '').strip(),
                'vmta': (row.get('vmta') or '').strip(),
                'jobId': jid,
                'envId': eid,
                'dsnDiag': (row.get('dsnDiag') or '').strip(),
                'dsnStatus': (row.get('dsnStatus') or '').strip(),
                'dlvSourceIp': (row.get('dlvSourceIp') or '').strip(),
                'rcpt': (row.get('rcpt') or '').strip(),
                'timeLogged': (row.get('timeLogged') or '').strip(),
            }}
print(json.dumps(results))
"""
    try:
        client = get_ssh_client(server)
        _code, out = run_python_stdin(client, script, timeout=45)
        for line in reversed((out or "").splitlines()):
            line = line.strip()
            if line.startswith("{") and line.endswith("}"):
                return json.loads(line)
    except Exception as exc:
        log.warning("Failed reading PMTA accounting on %s: %s", server.get("name"), exc)
    return {}


def fetch_pmta_queue_errors(server: dict[str, Any]) -> dict[tuple[str, str], dict[str, Any]]:
    """Read live `pmta show queues` to capture active queue deferrals/timeouts (e.g. ETIMEDOUT)."""
    out_map: dict[tuple[str, str], dict[str, Any]] = {}
    try:
        client = get_ssh_client(server)
        _code, out = run_ssh(client, "pmta show queues 2>/dev/null", timeout=20)
        for line in (out or "").splitlines():
            line = line.strip()
            if not line or line.startswith(("queue", "---", "*/*", "0 of")) or "matching queues" in line:
                continue
            parts = line.split(None, 5)
            if len(parts) < 3 or "/" not in parts[0]:
                continue
            qname = parts[0]
            dom, vmta = qname.split("/", 1)
            if not parts[1].isdigit():
                continue
            rcpts = int(parts[1])
            # Extract trailing error text after numeric columns (rcpt, kbytes, conn, [st], [retry])
            # Format: domain/vmta  #rcpt  kbytes  conn  [st]  [retry]  last error
            m = re.match(r"^\S+\s+\d+\s+[\d.]+\s+\d+(?:\s+\S+)?(?:\s+\d+[smhd]?)?\s+(.*)$", line)
            last_err = m.group(1).strip() if m else ""
            out_map[(dom.lower(), vmta.lower())] = {
                "rcpts": rcpts,
                "last_error": last_err,
            }
    except Exception as exc:
        log.warning("Failed reading PMTA queues on %s: %s", server.get("name"), exc)
    return out_map


_SMTP_CODE_RE = re.compile(r"\b([245]\d{2})\b")
_ENHANCED_RE = re.compile(r"\b([245]\.\d{1,3}\.\d{1,3})\b")


def parse_dsn_diagnostics(
    record_type: str,
    bounce_cat: str,
    dsn_diag: str,
    dsn_status: str = "",
) -> dict[str, Any]:
    """Parse PowerMTA accounting record into structured SMTP codes, bounce reason, and canonical status."""
    rtype = str(record_type or "").strip().lower()
    bcat = str(bounce_cat or "").strip().lower()
    diag = str(dsn_diag or "").strip()
    blob = f"{dsn_status} {diag}".strip()
    low = blob.lower()

    m_code = _SMTP_CODE_RE.search(blob)
    smtp_code = m_code.group(1) if m_code else ""
    m_enh = _ENHANCED_RE.search(blob)
    enhanced_code = m_enh.group(1) if m_enh else (dsn_status.strip() if _ENHANCED_RE.match(dsn_status.strip()) else "")

    if rtype == "d":
        return {
            "status": "smtp_accepted",
            "smtp_code": smtp_code or "250",
            "enhanced_status_code": enhanced_code or "2.0.0",
            "bounce_type": "",
            "bounce_category": bcat,
            "bounce_reason": "",
            "remote_server_response": diag or "250 2.0.0 OK (Accepted by remote MX)",
        }

    if rtype == "t":
        status = "deferred"
        if "timeout" in low or "timed out" in low:
            status = "timeout"
        elif "dns" in low or "nxdomain" in low or "no mx" in low or "host not found" in low:
            status = "dns_failure"
        elif "auth" in low or smtp_code == "535" or "5.7.3" in low:
            status = "auth_failed"
        elif "connection refused" in low or "connection failed" in low or "unreachable" in low:
            status = "connection_failed"
        return {
            "status": status,
            "smtp_code": smtp_code or "421",
            "enhanced_status_code": enhanced_code,
            "bounce_type": "soft",
            "bounce_category": bcat or "transient",
            "bounce_reason": diag[:400] or "Temporarily deferred by remote server",
            "remote_server_response": diag,
        }

    # Bounce / failure classification
    bounce_type = "hard" if smtp_code.startswith("5") or bcat in ("bad-mailbox", "bad-domain", "inactive-mailbox") else "soft"

    if (
        smtp_code in ("535", "530", "534")
        or "authentication unsuccessful" in low
        or "auth" in low and ("fail" in low or "denied" in low or "invalid" in low or "5.7.139" in low or "5.7.3" in low)
        or "smtpclientauthentication is disabled" in low
    ):
        status = "auth_failed"
        bounce_type = "auth"
    elif (
        bcat in ("bad-domain", "routing-errors")
        or "dns" in low
        or "nxdomain" in low
        or "domain not found" in low
        or "no mx" in low
        or "host not found" in low
        or "statusdnsnameerror" in low
    ):
        status = "dns_failure"
        bounce_type = "dns"
    elif "timed out" in low or "timeout" in low:
        status = "timeout"
        bounce_type = "timeout"
    elif (
        "connection refused" in low
        or "connection reset" in low
        or "connection closed" in low
        or "network is unreachable" in low
        or "cannot connect" in low
        or "no route to host" in low
    ):
        status = "connection_failed"
        bounce_type = "connection"
    elif (
        bcat in ("spam-related", "policy-related", "virus-related", "content-related", "protocol-errors", "relaying-issues")
        or "blacklist" in low
        or "blocked" in low
        or "spam" in low
        or "policy" in low
        or "rejected" in low
        or "aup#" in low
        or enhanced_code.startswith("5.7.")
    ):
        status = "smtp_rejected"
        bounce_type = "policy"
    elif bcat in ("bad-mailbox", "inactive-mailbox", "quota-issues", "message-expired", "other") or smtp_code.startswith("5"):
        status = "bounced"
    else:
        status = "unknown_error"

    return {
        "status": status,
        "smtp_code": smtp_code,
        "enhanced_status_code": enhanced_code,
        "bounce_type": bounce_type,
        "bounce_category": bcat or "other",
        "bounce_reason": diag[:500] or f"Bounce ({bcat or 'unspecified'})",
        "remote_server_response": diag,
    }


def _slug(val: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(val or "").lower()).strip("-")[:48]


PMTATEST_GRAPH_PROXY_PORT = 2536
PMTATEST_GRAPH_PROXY_DIR = "/opt/pmtatest-oauth2"
PMTATEST_GRAPH_PROXY_VERSION = "2026-12-02-pmtatest-graph-v1"
_GRAPH_OVERRIDE_DOMAINS = (
    "*",
    "gmail.queue",
    "hotmail.queue",
    "hotmailjp.queue",
    "hotmailuk.queue",
    "hotmailch.queue",
    "aol.queue",
    "aoljp.queue",
    "yahoo.queue",
    "yahooeu.queue",
    "yahooam.queue",
    "yahooas.queue",
    "comcast.net",
    "cox.net",
    "earthlink.net",
)


def deploy_office_graph_vmtas_to_server(
    server: dict[str, Any],
    users: list[dict[str, Any]],
    *,
    tenant_id: str = "",
    client_id: str = "",
    client_secret: str = "",
) -> dict[str, Any]:
    """Deploy isolated Office 365 Graph API VMTAs + local Graph proxy (port 2536) onto a PowerMTA server.

    Uses /etc/pmta/vmtas/pmtatest-o365-g-*.conf and /opt/pmtatest-oauth2 (port 2536) so
    mailflow-jm's VMTAs and /opt/mailflow-oauth2 (port 2526/2527/2528) are NEVER touched.
    All Entra OAuth2 tokens and Graph /sendMail calls exit from THIS PowerMTA server's IP.
    """
    from pathlib import Path

    source_ip = str(server.get("main_ip") or server.get("host") or "").strip()
    source_host = f"mail.{source_ip}.nip.io" if source_ip and ":" not in source_ip else "localhost"

    files_to_write: dict[str, str] = {}
    deployed: list[dict[str, Any]] = []
    proxy_accounts: dict[str, dict[str, str]] = {}
    secrets_to_mask: list[str] = []
    if client_secret:
        secrets_to_mask.append(client_secret)

    for u in users:
        upn = str(u["user_principal_name"]).strip().lower()
        pw = str(u.get("password") or "")
        if pw:
            secrets_to_mask.append(pw)
        vmta_name = f"{OFFICE_TEST_VMTA_PREFIX}-g-{_slug(upn)}"
        conf_path = f"/etc/pmta/vmtas/{vmta_name}.conf"
        lines = [
            f"<virtual-mta {vmta_name}>",
            f"    smtp-source-host {source_ip} {source_host}",
        ]
        for dom in _GRAPH_OVERRIDE_DOMAINS:
            lines.extend([
                f"    <domain {dom}>",
                f"        smtp-hosts 127.0.0.1:{PMTATEST_GRAPH_PROXY_PORT}",
                f"        auth-username {upn}",
                "        auth-password graph",
                "        use-starttls yes",
                "        require-starttls no",
                "    </domain>",
            ])
        lines.extend(["</virtual-mta>", ""])
        files_to_write[conf_path] = "\n".join(lines)
        proxy_accounts[upn] = {
            "password": pw,
            "tenant_id": str(tenant_id or u.get("tenant_id") or "common").strip() or "common",
            "client_id": str(client_id or "").strip(),
            "client_secret": str(client_secret or "").strip(),
            "public_client_id": "d3590ed6-52b3-4102-aeff-aad2292ab01c",
        }
        deployed.append({
            "user_principal_name": upn,
            "domain": u.get("domain", ""),
            "vmta_name": vmta_name,
            "conf_file": conf_path,
            "server_id": int(server["id"]),
            "server_name": server.get("name", ""),
            "sending_ip": source_ip,
            "transport": "graph",
        })

    if not files_to_write:
        return {"ok": True, "deployed": [], "message": "No users to deploy"}

    try:
        proxy_src = (Path(__file__).resolve().parent / "pmtatest_graph_proxy.py").read_text(encoding="utf-8")
        client = get_ssh_client(server)

        # 1. Merge accounts into /opt/pmtatest-oauth2/config.json and ensure systemd service on 127.0.0.1:2536
        setup_payload = {
            "root": PMTATEST_GRAPH_PROXY_DIR,
            "port": PMTATEST_GRAPH_PROXY_PORT,
            "version": PMTATEST_GRAPH_PROXY_VERSION,
            "proxy_src": proxy_src,
            "accounts": proxy_accounts,
        }
        blob = base64.b64encode(json.dumps(setup_payload).encode("utf-8")).decode("ascii")
        setup_script = f"""import base64, json, os, socket, subprocess, time
from pathlib import Path

cfg = json.loads(base64.b64decode({blob!r}).decode("utf-8"))
root = Path(cfg["root"])
port = int(cfg["port"])
ver = cfg["version"]
root.mkdir(parents=True, exist_ok=True)
try:
    os.chmod(root, 0o700)
except OSError:
    pass

cfg_path = root / "config.json"
existing = {{}}
if cfg_path.is_file():
    try:
        parsed = json.loads(cfg_path.read_text(encoding="utf-8"))
        if isinstance(parsed, dict) and isinstance(parsed.get("accounts"), dict):
            existing = parsed["accounts"]
    except Exception:
        existing = {{}}

for k, v in (cfg.get("accounts") or {{}}).items():
    existing[str(k).strip().lower()] = v

tmp_cfg = root / "config.json.tmp"
tmp_cfg.write_text(json.dumps({{"accounts": existing}}, indent=2), encoding="utf-8")
os.chmod(tmp_cfg, 0o600)
tmp_cfg.replace(cfg_path)

proxy_path = root / "proxy.py"
need_restart = True
if proxy_path.is_file():
    try:
        cur = proxy_path.read_text(encoding="utf-8", errors="ignore")
        if ver in cur:
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            s.settimeout(1.5)
            try:
                s.connect(("127.0.0.1", port))
                need_restart = False
            except Exception:
                need_restart = True
            finally:
                s.close()
    except Exception:
        need_restart = True

if need_restart:
    proxy_path.write_text(cfg["proxy_src"], encoding="utf-8")
    os.chmod(proxy_path, 0o600)
    crt = root / "tls.crt"
    key = root / "tls.key"
    if not (crt.is_file() and key.is_file()):
        subprocess.run(
            ["openssl", "req", "-x509", "-nodes", "-newkey", "rsa:2048",
             "-keyout", str(key), "-out", str(crt), "-days", "3650", "-subj", "/CN=127.0.0.1"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=20,
        )
        for p in (crt, key):
            if p.is_file():
                os.chmod(p, 0o600)
    unit = (
        "[Unit]\\n"
        "Description=PMTA Pulse Isolated Office 365 Graph Proxy\\n"
        "After=network.target\\n\\n"
        "[Service]\\n"
        "Type=simple\\n"
        f"ExecStart=/usr/bin/python3 {{proxy_path}}\\n"
        "Restart=always\\n"
        "RestartSec=2\\n\\n"
        "[Install]\\n"
        "WantedBy=multi-user.target\\n"
    )
    Path("/etc/systemd/system/pmtatest-oauth2.service").write_text(unit, encoding="utf-8")
    r = subprocess.run(
        ["sh", "-c", "systemctl daemon-reload && systemctl enable pmtatest-oauth2.service && systemctl restart pmtatest-oauth2.service"],
        capture_output=True, text=True, timeout=25,
    )
    if r.returncode != 0:
        subprocess.run(
            ["sh", "-c", f"pkill -f '{{proxy_path}}' 2>/dev/null; true; nohup /usr/bin/python3 {{proxy_path}} >{{root}}/proxy.log 2>&1 &"],
            timeout=10,
        )
    # Wait up to 4s for listener on 127.0.0.1:2536
    up = False
    for _ in range(16):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(0.5)
        try:
            s.connect(("127.0.0.1", port))
            up = True
            break
        except Exception:
            time.sleep(0.25)
        finally:
            s.close()
    if not up:
        print("PROXY_ERR: listener did not come up on 127.0.0.1:" + str(port))
        raise SystemExit(1)

print("PROXY_OK")
"""
        pcode, pout = run_python_stdin(client, setup_script, timeout=40)
        if pcode != 0 or "PROXY_OK" not in (pout or ""):
            safe_p = mask_secret_in_text(pout or f"exit={pcode}", secrets_to_mask)
            return {"ok": False, "deployed": [], "message": f"Graph proxy setup failed: {safe_p[:260]}"}

        # 2. Deploy isolated PMTA Graph VMTA .conf files & pmta reload in 1 SSH call
        tar_buf = io.BytesIO()
        with tarfile.open(fileobj=tar_buf, mode="w:gz") as tf:
            for path, content in files_to_write.items():
                raw = content.encode("utf-8")
                ti = tarfile.TarInfo(name=os.path.basename(path))
                ti.size = len(raw)
                ti.mode = 0o644
                tf.addfile(ti, io.BytesIO(raw))
        tar_bytes = tar_buf.getvalue()

        cmd = (
            f"tar -xzf - -C /etc/pmta/vmtas && "
            f"chmod 644 /etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-*.conf 2>/dev/null || true; "
            f"chown pmta:pmta /etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-*.conf 2>/dev/null || true; "
            f"pmta reload 2>&1"
        )
        stdin, stdout, stderr = client.exec_command(cmd, timeout=30)
        chan = stdout.channel
        try:
            chan.settimeout(30)
        except Exception:
            pass
        stdin.write(tar_bytes)
        stdin.flush()
        stdin.channel.shutdown_write()
        out = stdout.read().decode("utf-8", errors="replace")
        err = stderr.read().decode("utf-8", errors="replace")
        code = chan.recv_exit_status()
        combined = (out + ("\n" + err if err.strip() else "")).strip()
        safe_out = mask_secret_in_text(combined, secrets_to_mask)
        has_err = "error:" in safe_out.lower() or "eacces" in safe_out.lower() or "failed" in safe_out.lower()
        ok = (code == 0) and not has_err
        if ok:
            time.sleep(0.35)
        return {
            "ok": ok,
            "deployed": deployed if ok else [],
            "message": safe_out[:300] or f"Deployed {len(deployed)} isolated Office Graph VMTA(s) on port {PMTATEST_GRAPH_PROXY_PORT} and reloaded PMTA",
        }
    except Exception as exc:
        discard_ssh_client(int(server["id"]))
        return {
            "ok": False,
            "deployed": [],
            "message": mask_secret_in_text(str(exc), secrets_to_mask)[:300],
        }


def deploy_office_test_vmtas_to_server(
    server: dict[str, Any],
    users: list[dict[str, Any]],
) -> dict[str, Any]:
    """Deploy isolated Office 365 SMTP test VMTAs onto a PowerMTA server.

    Uses prefix /etc/pmta/vmtas/pmtatest-o365-*.conf so mailflow-jm's VMTAs are NEVER touched.
    """
    source_ip = str(server.get("main_ip") or server.get("host") or "").strip()
    # Exact mailflow-jm _default_hostname(source_ip) pattern: mail.<ip>.nip.io
    source_host = f"mail.{source_ip}.nip.io" if source_ip and ":" not in source_ip else "localhost"

    files_to_write: dict[str, str] = {}
    deployed: list[dict[str, Any]] = []
    secrets_to_mask: list[str] = []

    for u in users:
        upn = str(u["user_principal_name"]).strip().lower()
        pw = str(u["password"])
        if pw:
            secrets_to_mask.append(pw)
        vmta_name = f"{OFFICE_TEST_VMTA_PREFIX}-{_slug(upn)}"
        conf_path = f"/etc/pmta/vmtas/{vmta_name}.conf"
        # Quote password if it contains '#' or whitespace so PMTA never parses it as a comment
        pw_val = f'"{pw}"' if any(ch in pw for ch in ("#", " ", "\t", ";")) else pw
        # Exact mailflow-jm build_smtp_vmta_content() directives (obeys Main App pause/resume hold)
        conf_body = "\n".join([
            f"<virtual-mta {vmta_name}>",
            f"    smtp-source-host {source_ip} {source_host}",
            "    <domain *>",
            "        smtp-hosts smtp.office365.com:587",
            f"        auth-username {upn}",
            f"        auth-password {pw_val}",
            "        use-starttls yes",
            "        require-starttls no",
            "    </domain>",
            "</virtual-mta>",
            "",
        ])
        files_to_write[conf_path] = conf_body
        deployed.append({
            "user_principal_name": upn,
            "domain": u.get("domain", ""),
            "vmta_name": vmta_name,
            "conf_file": conf_path,
            "server_id": int(server["id"]),
            "server_name": server.get("name", ""),
            "sending_ip": source_ip,
        })

    if not files_to_write:
        return {"ok": True, "deployed": [], "message": "No users to deploy"}

    try:
        # Pack all VMTA .conf files into a single in-memory tar.gz and deploy + chmod + chown + pmta reload in 1 SSH call!
        tar_buf = io.BytesIO()
        with tarfile.open(fileobj=tar_buf, mode="w:gz") as tf:
            for path, content in files_to_write.items():
                raw = content.encode("utf-8")
                ti = tarfile.TarInfo(name=os.path.basename(path))
                ti.size = len(raw)
                ti.mode = 0o644
                tf.addfile(ti, io.BytesIO(raw))
        tar_bytes = tar_buf.getvalue()

        client = get_ssh_client(server)
        cmd = (
            f"tar -xzf - -C /etc/pmta/vmtas && "
            f"chmod 644 /etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-*.conf 2>/dev/null || true; "
            f"chown pmta:pmta /etc/pmta/vmtas/{OFFICE_TEST_VMTA_PREFIX}-*.conf 2>/dev/null || true; "
            f"pmta reload 2>&1"
        )
        stdin, stdout, stderr = client.exec_command(cmd, timeout=30)
        chan = stdout.channel
        try:
            chan.settimeout(30)
        except Exception:
            pass
        stdin.write(tar_bytes)
        stdin.flush()
        stdin.channel.shutdown_write()
        out = stdout.read().decode("utf-8", errors="replace")
        err = stderr.read().decode("utf-8", errors="replace")
        code = chan.recv_exit_status()
        combined = (out + ("\n" + err if err.strip() else "")).strip()
        safe_out = mask_secret_in_text(combined, secrets_to_mask)
        has_err = "error:" in safe_out.lower() or "eacces" in safe_out.lower() or "failed" in safe_out.lower()
        ok = (code == 0) and not has_err
        if ok:
            time.sleep(0.35)
        return {
            "ok": ok,
            "deployed": deployed if ok else [],
            "message": safe_out[:300] or f"Deployed {len(deployed)} isolated Office test VMTA(s) and reloaded PMTA",
        }
    except Exception as exc:
        discard_ssh_client(int(server["id"]))
        return {
            "ok": False,
            "deployed": [],
            "message": mask_secret_in_text(str(exc), secrets_to_mask)[:300],
        }


def cleanup_office_test_vmtas_on_server(
    server: dict[str, Any],
    conf_files: list[str] | None = None,
    *,
    match_emails: list[str] | None = None,
    match_domains: list[str] | None = None,
) -> dict[str, Any]:
    """Remove ONLY isolated pmtatest-o365-*.conf files from a PowerMTA server.

    Supports exact conf_files, UPN/email matching (checks BOTH filename slugs
    [:48]/[:56] AND auth-username inside each pmtatest-o365-*.conf), domain
    matching, or full prefix sweep when no filters are given. Runs via stdin
    so large batches never hit shell argv limits, verifies removal on disk,
    and reloads PMTA cleanly.
    """
    prefix_dir = "/etc/pmta/vmtas"
    prefix_head = f"{OFFICE_TEST_VMTA_PREFIX}-"
    safe_paths: list[str] = []
    if conf_files is not None:
        for p in conf_files:
            p = str(p or "").strip()
            if p.startswith(f"{prefix_dir}/{prefix_head}") and p.endswith(".conf") and ".." not in p:
                safe_paths.append(p)
    emails_clean = sorted({str(e or "").strip().lower() for e in (match_emails or []) if "@" in str(e or "")})
    domains_clean = sorted({str(d or "").strip().lower().lstrip("@") for d in (match_domains or []) if str(d or "").strip()})
    sweep_all = (conf_files is None) and (not emails_clean) and (not domains_clean)

    if not sweep_all and not safe_paths and not emails_clean and not domains_clean:
        return {"ok": True, "removed": 0, "removed_files": [], "message": "Nothing to clean up"}

    payload = {
        "dir": prefix_dir,
        "prefix": prefix_head,
        "sweep_all": sweep_all,
        "exact_paths": sorted(set(safe_paths)),
        "emails": emails_clean,
        "domains": domains_clean,
    }
    remote_script = f"""import glob, json, os, re, subprocess
cfg = json.loads({json.dumps(json.dumps(payload))})
d = cfg["dir"]
pref = cfg["prefix"]
exact = set(cfg["exact_paths"])
emails = set(cfg["emails"])
domains = set(cfg["domains"])
sweep_all = bool(cfg["sweep_all"])

email_slugs = set()
for em in emails:
    s_full = re.sub(r"[^a-z0-9]+", "-", em).strip("-")
    if s_full:
        email_slugs.add(s_full[:48])
        email_slugs.add(s_full[:56])

targets = set()
for p in exact:
    if os.path.isfile(p):
        targets.add(p)

if sweep_all or emails or domains:
    for path in glob.glob(os.path.join(d, pref + "*.conf")):
        if path in targets:
            continue
        if sweep_all:
            targets.add(path)
            continue
        base = os.path.basename(path)
        stem = base[len(pref):-5] if base.startswith(pref) and base.endswith(".conf") else ""
        stem_clean = stem[2:] if stem.startswith("g-") else stem
        if (stem and stem in email_slugs) or (stem_clean and stem_clean in email_slugs):
            targets.add(path)
            continue
        try:
            txt = open(path, "r", encoding="utf-8", errors="ignore").read()
        except Exception:
            continue
        m = re.search(r"(?im)^\\s*auth-username\\s+([^\\s#;]+)", txt)
        if m:
            au = m.group(1).strip().strip('"\\'').lower()
            if au in emails:
                targets.add(path)
                continue
            if "@" in au and au.split("@", 1)[1] in domains:
                targets.add(path)
                continue

removed = []
errors = []
for path in sorted(targets):
    try:
        os.unlink(path)
        if not os.path.exists(path):
            removed.append(path)
        else:
            errors.append(f"still exists: {{path}}")
    except FileNotFoundError:
        pass
    except Exception as exc:
        errors.append(f"{{path}}: {{exc}}")

reload_msg = ""
reload_rc = 0
if removed:
    pr = subprocess.run(["pmta", "reload"], capture_output=True, text=True, timeout=25)
    reload_rc = pr.returncode
    reload_msg = ((pr.stdout or "") + " " + (pr.stderr or "")).strip()[:240]

# Also prune matching accounts from isolated /opt/pmtatest-oauth2/config.json (never touching /opt/mailflow-oauth2)
proxy_cfg = "/opt/pmtatest-oauth2/config.json"
if os.path.isfile(proxy_cfg):
    try:
        pdata = json.loads(open(proxy_cfg, "r", encoding="utf-8").read())
        accs = pdata.get("accounts") if isinstance(pdata, dict) else None
        if isinstance(accs, dict):
            removed_upns = set()
            for k in list(accs.keys()):
                kl = str(k).strip().lower()
                if sweep_all or kl in emails or ("@" in kl and kl.split("@", 1)[1] in domains):
                    accs.pop(k, None)
                    removed_upns.add(kl)
            if removed_upns:
                tmp_p = proxy_cfg + ".tmp"
                with open(tmp_p, "w", encoding="utf-8") as wfh:
                    wfh.write(json.dumps({{"accounts": accs}}, indent=2))
                os.chmod(tmp_p, 0o600)
                os.replace(tmp_p, proxy_cfg)
    except Exception:
        pass

print(json.dumps({{
    "removed": len(removed),
    "removed_files": removed[:200],
    "errors": errors[:20],
    "reload_rc": reload_rc,
    "reload_msg": reload_msg,
}}))
"""

    last_err = ""
    for attempt in range(2):
        try:
            client = get_ssh_client(server)
            code, out = run_python_stdin(client, remote_script, timeout=45)
            parsed: dict[str, Any] = {}
            for line in reversed((out or "").splitlines()):
                line = line.strip()
                if line.startswith("{") and line.endswith("}"):
                    try:
                        parsed = json.loads(line)
                        break
                    except Exception:
                        pass
            if code == 0 and parsed:
                errs = parsed.get("errors") or []
                rem_cnt = int(parsed.get("removed") or 0)
                r_msg = str(parsed.get("reload_msg") or "")
                msg = (
                    f"Removed {rem_cnt} test VMTA file(s)"
                    + (f" ({r_msg})" if r_msg else " and reloaded PMTA")
                    if rem_cnt
                    else "No matching test VMTA files on server"
                )
                return {
                    "ok": len(errs) == 0,
                    "removed": rem_cnt,
                    "removed_files": parsed.get("removed_files") or [],
                    "errors": errs,
                    "message": ("; ".join(errs) if errs else msg)[:300],
                }
            last_err = (out or f"exit={code}")[:300]
            discard_ssh_client(int(server["id"]))
        except Exception as exc:
            last_err = str(exc)[:300]
            discard_ssh_client(int(server["id"]))
            if attempt == 0:
                time.sleep(0.5)
    return {"ok": False, "removed": 0, "removed_files": [], "message": last_err or "SSH cleanup failed"}
