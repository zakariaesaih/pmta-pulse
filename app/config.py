"""Configuration and constants for PowerMTA Deliverability & Testing Platform."""

from __future__ import annotations

import os
from dotenv import load_dotenv

load_dotenv()

APP_NAME = os.getenv("APP_NAME", "PowerMTA Deliverability & Testing Platform")
APP_PORT = int(os.getenv("APP_PORT", "5002"))
FLASK_ENV = os.getenv("FLASK_ENV", "production")

SECRET_KEY = os.getenv("SECRET_KEY", "dev-change-me-in-production")
APP_ENCRYPTION_KEY = os.getenv("APP_ENCRYPTION_KEY", SECRET_KEY)
SOURCE_ENCRYPTION_KEY = os.getenv("SOURCE_ENCRYPTION_KEY", "")

# Own isolated PostgreSQL database
APP_DB_HOST = os.getenv("APP_DB_HOST", "pmta-tester-db")
APP_DB_PORT = int(os.getenv("APP_DB_PORT", "5432"))
APP_DB_NAME = os.getenv("APP_DB_NAME", "pmta_tester")
APP_DB_USER = os.getenv("APP_DB_USER", "pmta_tester")
APP_DB_PASSWORD = os.getenv("APP_DB_PASSWORD", "")

# Read-only source mailflow_jm PostgreSQL database
SOURCE_DB_HOST = os.getenv("SOURCE_DB_HOST", "postgres")
SOURCE_DB_PORT = int(os.getenv("SOURCE_DB_PORT", "5432"))
SOURCE_DB_NAME = os.getenv("SOURCE_DB_NAME", "mailflow_jm")
SOURCE_DB_USER = os.getenv("SOURCE_DB_USER", "pmta_tester_ro")
SOURCE_DB_PASSWORD = os.getenv("SOURCE_DB_PASSWORD", "")

# Initial Admin credentials
ADMIN_EMAIL = os.getenv("ADMIN_EMAIL", "admin@pmta-tester.local")
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "ChangeMeNow123!")

SESSION_COOKIE_SECURE = os.getenv("SESSION_COOKIE_SECURE", "false").lower() in ("1", "true", "yes")
SESSION_LIFETIME_HOURS = int(os.getenv("SESSION_LIFETIME_HOURS", "168"))
LOGIN_MAX_ATTEMPTS = int(os.getenv("LOGIN_MAX_ATTEMPTS", "10"))
LOGIN_LOCKOUT_SECONDS = int(os.getenv("LOGIN_LOCKOUT_SECONDS", "300"))

# Testing engine defaults
MAX_CONCURRENT_TESTS = int(os.getenv("MAX_CONCURRENT_TESTS", "8"))
DEFAULT_VERIFY_WAIT_SEC = int(os.getenv("DEFAULT_VERIFY_WAIT_SEC", "18"))
DEFAULT_IMAP_POLL_SEC = int(os.getenv("DEFAULT_IMAP_POLL_SEC", "45"))
RETENTION_DAYS = int(os.getenv("RETENTION_DAYS", "90"))
PMTA_LOCAL_SMTP_PORT = int(os.getenv("PMTA_LOCAL_SMTP_PORT", "2525"))
OFFICE_TEST_VMTA_PREFIX = "pmtatest-o365"

# Canonical 11 final test result statuses + lifecycle states
STATUS_LABELS: dict[str, str] = {
    "delivered_inbox": "Delivered to inbox",
    "delivered_spam": "Delivered to spam",
    "delivered_unknown": "Delivered, placement unknown",
    "smtp_accepted": "SMTP accepted, awaiting confirmation",
    "bounced": "Bounced",
    "smtp_rejected": "SMTP rejected",
    "connection_failed": "Connection failed",
    "auth_failed": "Authentication failed",
    "timeout": "Timeout",
    "dns_failure": "DNS failure",
    "unknown_error": "Unknown/error",
    "queued": "Queued",
    "running": "Running",
    "deferred": "Deferred",
    "cancelled": "Cancelled",
}

SUCCESS_STATUSES = frozenset({"delivered_inbox", "delivered_spam", "delivered_unknown"})
FAILURE_STATUSES = frozenset({
    "bounced",
    "smtp_rejected",
    "connection_failed",
    "auth_failed",
    "timeout",
    "dns_failure",
    "unknown_error",
})
PENDING_STATUSES = frozenset({"queued", "running", "deferred", "smtp_accepted"})
RETRYABLE_STATUSES = frozenset({"connection_failed", "timeout", "deferred"})

PROVIDER_IMAP_DEFAULTS: dict[str, dict] = {
    "gmail": {"imap_host": "imap.gmail.com", "imap_port": 993, "imap_ssl": True, "inbox_folder": "INBOX", "spam_folder": "[Gmail]/Spam"},
    "outlook": {"imap_host": "outlook.office365.com", "imap_port": 993, "imap_ssl": True, "inbox_folder": "INBOX", "spam_folder": "Junk"},
    "yahoo": {"imap_host": "imap.mail.yahoo.com", "imap_port": 993, "imap_ssl": True, "inbox_folder": "INBOX", "spam_folder": "Bulk Mail"},
    "aol": {"imap_host": "imap.aol.com", "imap_port": 993, "imap_ssl": True, "inbox_folder": "INBOX", "spam_folder": "Bulk Mail"},
    "icloud": {"imap_host": "imap.mail.me.com", "imap_port": 993, "imap_ssl": True, "inbox_folder": "INBOX", "spam_folder": "Junk"},
    "zoho": {"imap_host": "imap.zoho.com", "imap_port": 993, "imap_ssl": True, "inbox_folder": "INBOX", "spam_folder": "Spam"},
    "custom": {"imap_host": "", "imap_port": 993, "imap_ssl": True, "inbox_folder": "INBOX", "spam_folder": "Spam"},
}
