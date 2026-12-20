"""Database pools (isolated app DB + strictly read-only source DB) and schema setup."""

from __future__ import annotations

import logging
import threading
from contextlib import contextmanager
from datetime import date, datetime
from decimal import Decimal
from typing import Any

import psycopg2
import psycopg2.extras
import psycopg2.pool

from app.config import (
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    APP_DB_HOST,
    APP_DB_NAME,
    APP_DB_PASSWORD,
    APP_DB_PORT,
    APP_DB_USER,
    DEFAULT_IMAP_POLL_SEC,
    DEFAULT_VERIFY_WAIT_SEC,
    MAX_CONCURRENT_TESTS,
    RETENTION_DAYS,
    SOURCE_DB_HOST,
    SOURCE_DB_NAME,
    SOURCE_DB_PASSWORD,
    SOURCE_DB_PORT,
    SOURCE_DB_USER,
)
from app.security import hash_password

log = logging.getLogger(__name__)

_app_pool: psycopg2.pool.ThreadedConnectionPool | None = None
_src_pool: psycopg2.pool.ThreadedConnectionPool | None = None
_pool_lock = threading.Lock()


def _get_app_pool() -> psycopg2.pool.ThreadedConnectionPool:
    global _app_pool
    if _app_pool is None:
        with _pool_lock:
            if _app_pool is None:
                _app_pool = psycopg2.pool.ThreadedConnectionPool(
                    minconn=2,
                    maxconn=24,
                    host=APP_DB_HOST,
                    port=APP_DB_PORT,
                    dbname=APP_DB_NAME,
                    user=APP_DB_USER,
                    password=APP_DB_PASSWORD,
                    connect_timeout=8,
                )
    return _app_pool


def _get_source_pool() -> psycopg2.pool.ThreadedConnectionPool:
    global _src_pool
    if _src_pool is None:
        with _pool_lock:
            if _src_pool is None:
                _src_pool = psycopg2.pool.ThreadedConnectionPool(
                    minconn=1,
                    maxconn=12,
                    host=SOURCE_DB_HOST,
                    port=SOURCE_DB_PORT,
                    dbname=SOURCE_DB_NAME,
                    user=SOURCE_DB_USER,
                    password=SOURCE_DB_PASSWORD,
                    connect_timeout=8,
                    options="-c default_transaction_read_only=on",
                )
    return _src_pool


@contextmanager
def get_app_conn():
    pool = _get_app_pool()
    conn = pool.getconn()
    try:
        if conn.closed:
            pool.putconn(conn, close=True)
            conn = pool.getconn()
        yield conn
        conn.commit()
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        try:
            pool.putconn(conn)
        except Exception:
            pass


@contextmanager
def get_source_conn():
    """Strictly read-only connection to mailflow_jm."""
    pool = _get_source_pool()
    conn = pool.getconn()
    try:
        if conn.closed:
            pool.putconn(conn, close=True)
            conn = pool.getconn()
        conn.set_session(readonly=True, autocommit=True)
        yield conn
    finally:
        try:
            pool.putconn(conn)
        except Exception:
            pass


@contextmanager
def get_source_watch_conn():
    """Scoped read-write connection to mailflow_jm (Postgres restricts role to ai_watch_* & ai_tasks only)."""
    pool = _get_source_pool()
    conn = pool.getconn()
    try:
        if conn.closed:
            pool.putconn(conn, close=True)
            conn = pool.getconn()
        conn.set_session(readonly=False, autocommit=False)
        yield conn
        conn.commit()
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        try:
            conn.set_session(readonly=True, autocommit=True)
        except Exception:
            pass
        try:
            pool.putconn(conn)
        except Exception:
            pass


def row_to_dict(row: Any) -> dict[str, Any]:
    if row is None:
        return {}
    out: dict[str, Any] = {}
    for k, v in dict(row).items():
        if isinstance(v, (datetime, date)):
            out[k] = v.isoformat()
        elif isinstance(v, Decimal):
            out[k] = float(v)
        else:
            out[k] = v
    return out


def rows_to_list(rows: Any) -> list[dict[str, Any]]:
    return [row_to_dict(r) for r in (rows or [])]


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS app_users (
    id SERIAL PRIMARY KEY,
    email VARCHAR(255) UNIQUE NOT NULL,
    name VARCHAR(200) NOT NULL DEFAULT 'Admin',
    password_hash TEXT NOT NULL,
    role VARCHAR(40) NOT NULL DEFAULT 'admin',
    active BOOLEAN NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app_settings (
    key VARCHAR(120) PRIMARY KEY,
    value_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS test_mailboxes (
    id SERIAL PRIMARY KEY,
    label VARCHAR(200) NOT NULL DEFAULT '',
    email VARCHAR(255) UNIQUE NOT NULL,
    provider VARCHAR(80) NOT NULL DEFAULT 'custom',
    protocol VARCHAR(30) NOT NULL DEFAULT 'imap',
    imap_host VARCHAR(255) NOT NULL DEFAULT '',
    imap_port INTEGER NOT NULL DEFAULT 993,
    imap_ssl BOOLEAN NOT NULL DEFAULT TRUE,
    imap_username VARCHAR(255) NOT NULL DEFAULT '',
    imap_password_enc TEXT NOT NULL DEFAULT '',
    inbox_folder VARCHAR(120) NOT NULL DEFAULT 'INBOX',
    spam_folder VARCHAR(120) NOT NULL DEFAULT 'Spam',
    assigned_test_types JSONB NOT NULL DEFAULT '["full","server","vmta","ip","route","smtp","office"]'::jsonb,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    last_checked_at TIMESTAMPTZ,
    last_check_ok BOOLEAN,
    last_check_msg TEXT NOT NULL DEFAULT '',
    discovered_folders JSONB NOT NULL DEFAULT '[]'::jsonb,
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS imap_domain_presets (
    domain VARCHAR(255) PRIMARY KEY,
    provider VARCHAR(80) NOT NULL DEFAULT 'custom',
    imap_host VARCHAR(255) NOT NULL DEFAULT '',
    imap_port INTEGER NOT NULL DEFAULT 993,
    imap_ssl BOOLEAN NOT NULL DEFAULT TRUE,
    inbox_folder VARCHAR(120) NOT NULL DEFAULT 'INBOX',
    spam_folder VARCHAR(120) NOT NULL DEFAULT 'Spam',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE imap_domain_presets ADD COLUMN IF NOT EXISTS protocol VARCHAR(30) NOT NULL DEFAULT 'imap';

INSERT INTO imap_domain_presets (domain, provider, imap_host, imap_port, imap_ssl, inbox_folder, spam_folder)
SELECT DISTINCT ON (LOWER(SPLIT_PART(email, '@', 2)))
    LOWER(SPLIT_PART(email, '@', 2)) AS domain,
    COALESCE(NULLIF(provider, ''), 'custom'),
    imap_host,
    COALESCE(imap_port, 993),
    COALESCE(imap_ssl, TRUE),
    COALESCE(NULLIF(inbox_folder, ''), 'INBOX'),
    COALESCE(NULLIF(spam_folder, ''), 'Spam')
FROM test_mailboxes
WHERE POSITION('@' IN email) > 0
  AND COALESCE(imap_host, '') <> ''
  AND LOWER(COALESCE(protocol, 'imap')) <> 'none'
ORDER BY LOWER(SPLIT_PART(email, '@', 2)), updated_at DESC, id DESC
ON CONFLICT (domain) DO NOTHING;

CREATE TABLE IF NOT EXISTS header_templates (
    id SERIAL PRIMARY KEY,
    name VARCHAR(200) UNIQUE NOT NULL,
    from_name VARCHAR(200) NOT NULL DEFAULT 'Deliverability Monitor',
    from_email VARCHAR(200) NOT NULL DEFAULT 'monitor',
    reply_email VARCHAR(200) NOT NULL DEFAULT 'reply',
    bounce_email VARCHAR(200) NOT NULL DEFAULT 'bounce',
    return_path VARCHAR(255) NOT NULL DEFAULT '',
    x_mailer VARCHAR(200) NOT NULL DEFAULT 'PMTA-Deliverability-Monitor/2.0',
    header_format TEXT NOT NULL DEFAULT '',
    subject_template VARCHAR(500) NOT NULL DEFAULT 'Deliverability Probe [__Server] [__IP] __Random_uniq[6,6,n]',
    body_mode VARCHAR(30) NOT NULL DEFAULT 'multipart',
    body_text TEXT NOT NULL DEFAULT 'Automated PowerMTA deliverability diagnostic message.\nTest ID: __TestID\nServer: __Server\nVMTA: __VMTA\nIP: __IP',
    body_html TEXT NOT NULL DEFAULT '<p>Automated PowerMTA deliverability diagnostic message.</p><ul><li>Test ID: <b>__TestID</b></li><li>Server: __Server</li><li>VMTA: __VMTA</li><li>IP: __IP</li></ul>',
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS test_schedules (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    scope_type VARCHAR(40) NOT NULL DEFAULT 'full',
    scope_filter JSONB NOT NULL DEFAULT '{}'::jsonb,
    mailbox_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    schedule_type VARCHAR(30) NOT NULL DEFAULT 'interval',
    interval_minutes INTEGER NOT NULL DEFAULT 360,
    cron_expr VARCHAR(120) NOT NULL DEFAULT '',
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_run_at TIMESTAMPTZ,
    last_run_id INTEGER,
    next_run_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS test_runs (
    id SERIAL PRIMARY KEY,
    run_uid VARCHAR(64) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL DEFAULT '',
    scope_type VARCHAR(40) NOT NULL DEFAULT 'full',
    scope_filter JSONB NOT NULL DEFAULT '{}'::jsonb,
    status VARCHAR(30) NOT NULL DEFAULT 'queued',
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    total_items INTEGER NOT NULL DEFAULT 0,
    completed_items INTEGER NOT NULL DEFAULT 0,
    inbox_count INTEGER NOT NULL DEFAULT 0,
    spam_count INTEGER NOT NULL DEFAULT 0,
    unknown_placement_count INTEGER NOT NULL DEFAULT 0,
    smtp_accepted_count INTEGER NOT NULL DEFAULT 0,
    bounced_count INTEGER NOT NULL DEFAULT 0,
    rejected_count INTEGER NOT NULL DEFAULT 0,
    conn_failed_count INTEGER NOT NULL DEFAULT 0,
    auth_failed_count INTEGER NOT NULL DEFAULT 0,
    timeout_count INTEGER NOT NULL DEFAULT 0,
    dns_failed_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    pending_count INTEGER NOT NULL DEFAULT 0,
    schedule_id INTEGER REFERENCES test_schedules(id) ON DELETE SET NULL,
    office_account_id INTEGER,
    created_by VARCHAR(200) NOT NULL DEFAULT 'admin',
    error_summary TEXT NOT NULL DEFAULT '',
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_test_runs_status ON test_runs(status);
CREATE INDEX IF NOT EXISTS idx_test_runs_created ON test_runs(created_at DESC);

CREATE TABLE IF NOT EXISTS test_items (
    id BIGSERIAL PRIMARY KEY,
    test_uid VARCHAR(64) UNIQUE NOT NULL,
    run_id INTEGER NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
    server_id INTEGER NOT NULL,
    server_name VARCHAR(200) NOT NULL DEFAULT '',
    server_ip VARCHAR(64) NOT NULL DEFAULT '',
    vmta_id INTEGER,
    vmta_name VARCHAR(255) NOT NULL DEFAULT '',
    vmta_type VARCHAR(50) NOT NULL DEFAULT 'default',
    route_type VARCHAR(80) NOT NULL DEFAULT 'direct',
    sending_ip VARCHAR(64) NOT NULL DEFAULT '',
    rdns VARCHAR(255) NOT NULL DEFAULT '',
    sending_domain VARCHAR(255) NOT NULL DEFAULT '',
    smtp_user VARCHAR(255) NOT NULL DEFAULT '',
    smtp_host VARCHAR(255) NOT NULL DEFAULT '',
    destination_mailbox_id INTEGER REFERENCES test_mailboxes(id) ON DELETE SET NULL,
    destination_email VARCHAR(255) NOT NULL DEFAULT '',
    destination_provider VARCHAR(80) NOT NULL DEFAULT 'custom',
    message_id VARCHAR(255) NOT NULL DEFAULT '',
    pmta_job_id VARCHAR(120) NOT NULL DEFAULT '',
    pmta_env_id VARCHAR(120) NOT NULL DEFAULT '',
    status VARCHAR(40) NOT NULL DEFAULT 'queued',
    smtp_stage_status VARCHAR(40) NOT NULL DEFAULT 'pending',
    smtp_code VARCHAR(20) NOT NULL DEFAULT '',
    enhanced_status_code VARCHAR(30) NOT NULL DEFAULT '',
    smtp_response TEXT NOT NULL DEFAULT '',
    smtp_transaction_log TEXT NOT NULL DEFAULT '',
    pmta_record_type VARCHAR(20) NOT NULL DEFAULT '',
    bounce_category VARCHAR(100) NOT NULL DEFAULT '',
    bounce_type VARCHAR(60) NOT NULL DEFAULT '',
    bounce_reason TEXT NOT NULL DEFAULT '',
    remote_server_response TEXT NOT NULL DEFAULT '',
    dsn_raw TEXT NOT NULL DEFAULT '',
    mailbox_verified BOOLEAN NOT NULL DEFAULT FALSE,
    mailbox_folder VARCHAR(120) NOT NULL DEFAULT '',
    mailbox_verified_at TIMESTAMPTZ,
    mailbox_evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
    retry_count INTEGER NOT NULL DEFAULT 0,
    error_log TEXT NOT NULL DEFAULT '',
    header_variant VARCHAR(120) NOT NULL DEFAULT '',
    sent_subject VARCHAR(500) NOT NULL DEFAULT '',
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE test_items ADD COLUMN IF NOT EXISTS header_variant VARCHAR(120) NOT NULL DEFAULT '';
ALTER TABLE test_items ADD COLUMN IF NOT EXISTS sent_subject VARCHAR(500) NOT NULL DEFAULT '';
ALTER TABLE test_items ADD COLUMN IF NOT EXISTS redirect_domain VARCHAR(255) NOT NULL DEFAULT '';
ALTER TABLE test_items ADD COLUMN IF NOT EXISTS link_type VARCHAR(64) NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_test_items_run ON test_items(run_id);
CREATE INDEX IF NOT EXISTS idx_test_items_run_id_asc ON test_items(run_id, id ASC);
CREATE INDEX IF NOT EXISTS idx_test_items_smtp_user_id ON test_items(smtp_user, id DESC);
CREATE INDEX IF NOT EXISTS idx_test_items_server_vmta_id ON test_items(server_id, vmta_name, id DESC);
CREATE INDEX IF NOT EXISTS idx_test_items_status ON test_items(status);
CREATE INDEX IF NOT EXISTS idx_test_items_server ON test_items(server_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_test_items_ip ON test_items(sending_ip);
CREATE INDEX IF NOT EXISTS idx_test_items_vmta ON test_items(vmta_name);
CREATE INDEX IF NOT EXISTS idx_test_items_msgid ON test_items(message_id);
CREATE INDEX IF NOT EXISTS idx_test_items_created ON test_items(created_at DESC);

CREATE TABLE IF NOT EXISTS office_test_users (
    id BIGSERIAL PRIMARY KEY,
    account_id INTEGER NOT NULL,
    account_name VARCHAR(200) NOT NULL DEFAULT '',
    domain VARCHAR(255) NOT NULL DEFAULT '',
    graph_user_id VARCHAR(120) NOT NULL DEFAULT '',
    user_principal_name VARCHAR(255) NOT NULL,
    display_name VARCHAR(255) NOT NULL DEFAULT '',
    sku_id VARCHAR(120) NOT NULL DEFAULT '',
    sku_name VARCHAR(200) NOT NULL DEFAULT '',
    password_enc TEXT NOT NULL DEFAULT '',
    deployed_servers JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_test_run_id INTEGER REFERENCES test_runs(id) ON DELETE SET NULL,
    last_test_status VARCHAR(40) NOT NULL DEFAULT '',
    last_dsn TEXT NOT NULL DEFAULT '',
    status VARCHAR(40) NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_office_test_users_acc ON office_test_users(account_id);
CREATE INDEX IF NOT EXISTS idx_office_test_users_upn ON office_test_users(user_principal_name);
CREATE INDEX IF NOT EXISTS idx_office_test_users_upn_lower ON office_test_users(LOWER(user_principal_name));
CREATE INDEX IF NOT EXISTS idx_office_test_users_status_id ON office_test_users(status, id DESC);

ALTER TABLE office_test_users ADD COLUMN IF NOT EXISTS user_purpose VARCHAR(20) NOT NULL DEFAULT 'warmup';
ALTER TABLE office_test_users ADD COLUMN IF NOT EXISTS last_placement VARCHAR(30) NOT NULL DEFAULT '';
ALTER TABLE office_test_users ADD COLUMN IF NOT EXISTS last_placement_detail TEXT NOT NULL DEFAULT '';
ALTER TABLE office_test_users ADD COLUMN IF NOT EXISTS last_tested_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS office_warmup_lists (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    email_count INTEGER NOT NULL DEFAULT 0,
    last_offset INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE office_warmup_lists ADD COLUMN IF NOT EXISTS last_offset INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS office_warmup_list_emails (
    id BIGSERIAL PRIMARY KEY,
    list_id INTEGER NOT NULL REFERENCES office_warmup_lists(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    provider VARCHAR(80) NOT NULL DEFAULT 'custom',
    active BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE(list_id, email)
);

CREATE INDEX IF NOT EXISTS idx_warmup_list_emails_list ON office_warmup_list_emails(list_id);

CREATE TABLE IF NOT EXISTS office_warmup_bookmarks (
    id SERIAL PRIMARY KEY,
    account_id INTEGER UNIQUE NOT NULL,
    account_name VARCHAR(200) NOT NULL DEFAULT '',
    primary_domain VARCHAR(255) NOT NULL DEFAULT '',
    status VARCHAR(30) NOT NULL DEFAULT 'active',
    current_day INTEGER NOT NULL DEFAULT 0,
    target_days INTEGER NOT NULL DEFAULT 30,
    daily_start_volume INTEGER NOT NULL DEFAULT 5,
    daily_increment INTEGER NOT NULL DEFAULT 5,
    daily_max_volume INTEGER NOT NULL DEFAULT 100,
    ramp_mode VARCHAR(30) NOT NULL DEFAULT 'linear',
    daily_growth_pct INTEGER NOT NULL DEFAULT 25,
    custom_schedule_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    delay_seconds DOUBLE PRECISION NOT NULL DEFAULT 1.5,
    max_per_user_per_day INTEGER NOT NULL DEFAULT 25,
    bounce_pause_pct DOUBLE PRECISION NOT NULL DEFAULT 20.0,
    users_per_domain INTEGER NOT NULL DEFAULT 1,
    distribute_mode VARCHAR(30) NOT NULL DEFAULT 'replicate',
    selected_domains_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    auto_create_users BOOLEAN NOT NULL DEFAULT TRUE,
    server_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    warmup_list_id INTEGER REFERENCES office_warmup_lists(id) ON DELETE SET NULL,
    auto_daily BOOLEAN NOT NULL DEFAULT FALSE,
    from_name VARCHAR(200) NOT NULL DEFAULT '',
    from_email VARCHAR(255) NOT NULL DEFAULT '',
    header_format TEXT NOT NULL DEFAULT '',
    body_mode VARCHAR(30) NOT NULL DEFAULT 'text',
    subject_template VARCHAR(500) NOT NULL DEFAULT 'Quick update __Random_uniq[4,4,n]',
    body_template TEXT NOT NULL DEFAULT 'Hello,\n\nChecking in with a brief status update for our team thread.\n\nBest regards,',
    notes TEXT NOT NULL DEFAULT '',
    last_run_date DATE,
    last_run_status VARCHAR(40) NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS ramp_mode VARCHAR(30) NOT NULL DEFAULT 'linear';
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS daily_growth_pct INTEGER NOT NULL DEFAULT 25;
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS custom_schedule_json JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS delay_seconds DOUBLE PRECISION NOT NULL DEFAULT 1.5;
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS max_per_user_per_day INTEGER NOT NULL DEFAULT 25;
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS bounce_pause_pct DOUBLE PRECISION NOT NULL DEFAULT 20.0;
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS users_per_domain INTEGER NOT NULL DEFAULT 1;
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS distribute_mode VARCHAR(30) NOT NULL DEFAULT 'replicate';
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS selected_domains_json JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS auto_create_users BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS from_name VARCHAR(200) NOT NULL DEFAULT '';
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS from_email VARCHAR(255) NOT NULL DEFAULT '';
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS header_format TEXT NOT NULL DEFAULT '';
ALTER TABLE office_warmup_bookmarks ADD COLUMN IF NOT EXISTS body_mode VARCHAR(30) NOT NULL DEFAULT 'text';

CREATE TABLE IF NOT EXISTS office_warmup_logs (
    id BIGSERIAL PRIMARY KEY,
    bookmark_id INTEGER NOT NULL REFERENCES office_warmup_bookmarks(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL,
    warmup_day INTEGER NOT NULL DEFAULT 1,
    run_date DATE NOT NULL DEFAULT CURRENT_DATE,
    server_id INTEGER,
    server_name VARCHAR(200) NOT NULL DEFAULT '',
    senders_used INTEGER NOT NULL DEFAULT 0,
    target_volume INTEGER NOT NULL DEFAULT 0,
    sent_count INTEGER NOT NULL DEFAULT 0,
    smtp_accepted_count INTEGER NOT NULL DEFAULT 0,
    inbox_count INTEGER NOT NULL DEFAULT 0,
    spam_count INTEGER NOT NULL DEFAULT 0,
    bounced_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(30) NOT NULL DEFAULT 'queued',
    details_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_warmup_logs_bookmark ON office_warmup_logs(bookmark_id, warmup_day DESC);
CREATE INDEX IF NOT EXISTS idx_office_warmup_logs_acc_id ON office_warmup_logs(account_id, id DESC);

CREATE TABLE IF NOT EXISTS office_auto_warmup_configs (
    id SERIAL PRIMARY KEY,
    account_id INTEGER UNIQUE NOT NULL,
    account_name VARCHAR(200) NOT NULL DEFAULT '',
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(30) NOT NULL DEFAULT 'idle',
    warmup_list_id INTEGER REFERENCES office_warmup_lists(id) ON DELETE SET NULL,
    test_mailbox_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    server_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    domain_pool JSONB NOT NULL DEFAULT '[]'::jsonb,
    user_mode VARCHAR(30) NOT NULL DEFAULT 'create_fresh',
    cleanup_old_users BOOLEAN NOT NULL DEFAULT TRUE,
    max_emails_per_user INTEGER NOT NULL DEFAULT 25,
    sku_id VARCHAR(120) NOT NULL DEFAULT '',
    distribute_mode VARCHAR(30) NOT NULL DEFAULT 'replicate',
    start_volume INTEGER NOT NULL DEFAULT 20,
    ramp_mode VARCHAR(30) NOT NULL DEFAULT 'add',
    ramp_step INTEGER NOT NULL DEFAULT 10,
    ramp_multiplier DOUBLE PRECISION NOT NULL DEFAULT 2.0,
    max_daily_volume INTEGER NOT NULL DEFAULT 5000,
    target_days INTEGER NOT NULL DEFAULT 30,
    current_day INTEGER NOT NULL DEFAULT 0,
    delay_seconds DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    run_hour_utc INTEGER NOT NULL DEFAULT 9,
    require_inbox_before_send BOOLEAN NOT NULL DEFAULT TRUE,
    regen_body BOOLEAN NOT NULL DEFAULT TRUE,
    regen_subject BOOLEAN NOT NULL DEFAULT TRUE,
    regen_from BOOLEAN NOT NULL DEFAULT TRUE,
    regen_domain BOOLEAN NOT NULL DEFAULT TRUE,
    max_inbox_attempts INTEGER NOT NULL DEFAULT 5,
    inbox_wait_seconds INTEGER NOT NULL DEFAULT 60,
    backup_warmup_list_id INTEGER REFERENCES office_warmup_lists(id) ON DELETE SET NULL,
    backup_test_mailbox_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    stage_max_attempts INTEGER NOT NULL DEFAULT 5,
    high_vol_threshold INTEGER NOT NULL DEFAULT 1000,
    high_vol_max_attempts INTEGER NOT NULL DEFAULT 10,
    burned_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
    burned_bodies JSONB NOT NULL DEFAULT '[]'::jsonb,
    burned_domains_by_mailbox JSONB NOT NULL DEFAULT '{}'::jsonb,
    burned_bodies_by_mailbox JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_winning_body TEXT NOT NULL DEFAULT '',
    from_name VARCHAR(200) NOT NULL DEFAULT '',
    subject_template VARCHAR(500) NOT NULL DEFAULT 'Quick update [un_4]',
    body_template TEXT NOT NULL DEFAULT 'Hello,\n\nSharing a brief update for our thread.\n\nBest regards,',
    body_mode VARCHAR(30) NOT NULL DEFAULT 'text',
    header_format TEXT NOT NULL DEFAULT '',
    last_run_at TIMESTAMPTZ,
    last_run_date DATE,
    last_run_id BIGINT,
    last_status_summary TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS office_auto_warmup_runs (
    id BIGSERIAL PRIMARY KEY,
    config_id INTEGER NOT NULL REFERENCES office_auto_warmup_configs(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL,
    account_name VARCHAR(200) NOT NULL DEFAULT '',
    warmup_day INTEGER NOT NULL DEFAULT 1,
    target_volume INTEGER NOT NULL DEFAULT 0,
    max_per_user INTEGER NOT NULL DEFAULT 25,
    users_created INTEGER NOT NULL DEFAULT 0,
    users_used INTEGER NOT NULL DEFAULT 0,
    sent_count INTEGER NOT NULL DEFAULT 0,
    delivered_count INTEGER NOT NULL DEFAULT 0,
    bounced_count INTEGER NOT NULL DEFAULT 0,
    status VARCHAR(30) NOT NULL DEFAULT 'running',
    stage TEXT NOT NULL DEFAULT '',
    percent INTEGER NOT NULL DEFAULT 0,
    winning_domain VARCHAR(255) NOT NULL DEFAULT '',
    winning_user VARCHAR(255) NOT NULL DEFAULT '',
    winning_from VARCHAR(255) NOT NULL DEFAULT '',
    winning_subject VARCHAR(500) NOT NULL DEFAULT '',
    winning_lane VARCHAR(30) NOT NULL DEFAULT 'primary',
    winning_list_id INTEGER,
    winning_mailbox_label VARCHAR(255) NOT NULL DEFAULT '',
    inbox_attempts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    error_text TEXT NOT NULL DEFAULT '',
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auto_warmup_runs_cfg ON office_auto_warmup_runs(config_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_auto_warmup_runs_acc ON office_auto_warmup_runs(account_id, id DESC);

CREATE TABLE IF NOT EXISTS office_health_checks (
    id BIGSERIAL PRIMARY KEY,
    account_id INTEGER NOT NULL,
    account_name VARCHAR(200) NOT NULL DEFAULT '',
    overall_status VARCHAR(30) NOT NULL DEFAULT 'unknown',
    graph_ok BOOLEAN NOT NULL DEFAULT FALSE,
    org_name VARCHAR(255) NOT NULL DEFAULT '',
    users_total INTEGER NOT NULL DEFAULT 0,
    domains_total INTEGER NOT NULL DEFAULT 0,
    domains_healthy INTEGER NOT NULL DEFAULT 0,
    domains_incomplete INTEGER NOT NULL DEFAULT 0,
    domains_pending INTEGER NOT NULL DEFAULT 0,
    licenses_total INTEGER NOT NULL DEFAULT 0,
    licenses_used INTEGER NOT NULL DEFAULT 0,
    licenses_available INTEGER NOT NULL DEFAULT 0,
    smtp_vmtas_active INTEGER NOT NULL DEFAULT 0,
    recent_test_success_rate DOUBLE PRECISION,
    domain_details_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    issues_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_office_health_account ON office_health_checks(account_id, checked_at DESC);
"""


DEFAULT_SETTINGS = {
    "max_concurrent_tests": MAX_CONCURRENT_TESTS,
    "default_delay_ms": 250,
    "default_max_retries": 2,
    "default_verify_wait_sec": DEFAULT_VERIFY_WAIT_SEC,
    "default_imap_poll_sec": DEFAULT_IMAP_POLL_SEC,
    "retention_days": RETENTION_DAYS,
    "rate_limit_per_server_per_min": 60,
    "telegram_bot_token": "",
    "telegram_chat_id": "",
    "tg_warmup_daily": True,
    "tg_warmup_finished": True,
    "tg_warmup_errors": True,
    "runner_layout": "classic",
}


def init_db() -> None:
    """Create schema, seed default admin user, default header template, and settings."""
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(SCHEMA_SQL)
            cur.execute("ALTER TABLE office_auto_warmup_configs ADD COLUMN IF NOT EXISTS burned_bodies JSONB NOT NULL DEFAULT '[]'::jsonb")
            cur.execute("ALTER TABLE office_auto_warmup_configs ADD COLUMN IF NOT EXISTS last_winning_body TEXT NOT NULL DEFAULT ''")
            cur.execute("ALTER TABLE office_auto_warmup_configs ADD COLUMN IF NOT EXISTS backup_warmup_list_id INTEGER REFERENCES office_warmup_lists(id) ON DELETE SET NULL")
            cur.execute("ALTER TABLE office_auto_warmup_configs ADD COLUMN IF NOT EXISTS backup_test_mailbox_ids JSONB NOT NULL DEFAULT '[]'::jsonb")
            cur.execute("ALTER TABLE office_auto_warmup_configs ADD COLUMN IF NOT EXISTS stage_max_attempts INTEGER NOT NULL DEFAULT 5")
            cur.execute("ALTER TABLE office_auto_warmup_configs ADD COLUMN IF NOT EXISTS high_vol_threshold INTEGER NOT NULL DEFAULT 1000")
            cur.execute("ALTER TABLE office_auto_warmup_configs ADD COLUMN IF NOT EXISTS high_vol_max_attempts INTEGER NOT NULL DEFAULT 10")
            cur.execute("ALTER TABLE office_auto_warmup_configs ADD COLUMN IF NOT EXISTS burned_domains_by_mailbox JSONB NOT NULL DEFAULT '{}'::jsonb")
            cur.execute("ALTER TABLE office_auto_warmup_configs ADD COLUMN IF NOT EXISTS burned_bodies_by_mailbox JSONB NOT NULL DEFAULT '{}'::jsonb")
            cur.execute("ALTER TABLE office_auto_warmup_configs ALTER COLUMN inbox_wait_seconds SET DEFAULT 60")
            cur.execute("ALTER TABLE office_auto_warmup_runs ADD COLUMN IF NOT EXISTS winning_lane VARCHAR(30) NOT NULL DEFAULT 'primary'")
            cur.execute("ALTER TABLE office_auto_warmup_runs ADD COLUMN IF NOT EXISTS winning_list_id INTEGER")
            cur.execute("ALTER TABLE office_auto_warmup_runs ADD COLUMN IF NOT EXISTS winning_mailbox_label VARCHAR(255) NOT NULL DEFAULT ''")
            # One-time upgrade of old default 22s IMAP wait -> 60s
            cur.execute("SELECT key FROM app_settings WHERE key = 'auto_warmup_wait60_migrated'")
            if not cur.fetchone():
                cur.execute("UPDATE office_auto_warmup_configs SET inbox_wait_seconds = 60 WHERE inbox_wait_seconds = 22")
                cur.execute("INSERT INTO app_settings (key, value_json) VALUES ('auto_warmup_wait60_migrated', 'true'::jsonb) ON CONFLICT (key) DO NOTHING")

            # Seed initial admin if none exists
            cur.execute("SELECT COUNT(*) FROM app_users")
            if int(cur.fetchone()[0]) == 0:
                cur.execute(
                    """
                    INSERT INTO app_users (email, name, password_hash, role)
                    VALUES (%s, %s, %s, 'admin')
                    ON CONFLICT (email) DO NOTHING
                    """,
                    (ADMIN_EMAIL.strip().lower(), "Administrator", hash_password(ADMIN_PASSWORD)),
                )

            # Seed default header template
            cur.execute("SELECT COUNT(*) FROM header_templates")
            if int(cur.fetchone()[0]) == 0:
                cur.execute(
                    """
                    INSERT INTO header_templates (
                        name, from_name, from_email, reply_email, bounce_email,
                        x_mailer, header_format, subject_template, body_mode,
                        body_text, body_html, is_default
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE)
                    """,
                    (
                        "Standard Deliverability Probe",
                        "Deliverability Monitor",
                        "probe",
                        "reply",
                        "bounce",
                        "PMTA-Deliverability-Monitor/2.0",
                        (
                            "From: __FromName <__FromEmail>\n"
                            "To: <__To>\n"
                            "Reply-To: __ReplyEmail\n"
                            "Subject: __Subject\n"
                            "Date: __Date\n"
                            "Message-ID: __MessageID\n"
                            "X-Mailer: __XMailer\n"
                            "MIME-Version: 1.0\n"
                        ),
                        "PMTA Probe [__Server] [__IP] __Random_uniq[6,6,n]",
                        "multipart",
                        (
                            "PowerMTA Deliverability Diagnostic Test\n"
                            "Test ID: __TestID\n"
                            "Server: __Server\n"
                            "VMTA: __VMTA\n"
                            "Sending IP: __IP\n"
                            "Timestamp: __Date\n"
                        ),
                        (
                            "<div style='font-family:Arial,sans-serif;font-size:14px;color:#1f2937;'>"
                            "<h3>PowerMTA Deliverability Diagnostic Test</h3>"
                            "<p><b>Test ID:</b> __TestID<br>"
                            "<b>Server:</b> __Server<br>"
                            "<b>VMTA:</b> __VMTA<br>"
                            "<b>Sending IP:</b> __IP<br>"
                            "<b>Timestamp:</b> __Date</p>"
                            "</div>"
                        ),
                    ),
                )

            # Seed default settings
            for k, v in DEFAULT_SETTINGS.items():
                cur.execute(
                    """
                    INSERT INTO app_settings (key, value_json)
                    VALUES (%s, %s)
                    ON CONFLICT (key) DO NOTHING
                    """,
                    (k, psycopg2.extras.Json(v)),
                )
    log.info("Database initialized successfully.")


def get_settings() -> dict[str, Any]:
    out = dict(DEFAULT_SETTINGS)
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT key, value_json FROM app_settings")
            for k, v in cur.fetchall() or []:
                out[k] = v
    return out


def update_settings(updates: dict[str, Any]) -> dict[str, Any]:
    allowed = set(DEFAULT_SETTINGS.keys())
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            for k, v in (updates or {}).items():
                if k in allowed:
                    cur.execute(
                        """
                        INSERT INTO app_settings (key, value_json, updated_at)
                        VALUES (%s, %s, NOW())
                        ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()
                        """,
                        (k, psycopg2.extras.Json(v)),
                    )
    return get_settings()
