"""Dedicated background worker & APScheduler process (never blocks the Flask web UI)."""

from __future__ import annotations

import logging
import signal
import sys
import threading
import time
from datetime import datetime, timedelta, timezone

import psycopg2.extras
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger

from app.db import get_app_conn, get_settings, init_db, rows_to_list
from app.office_auto_warmup import check_due_auto_warmups
from app.office_manager import execute_warmup_day
from app.test_engine import (
    create_test_run,
    execute_test_run,
    poll_accounting_for_run,
    verify_mailboxes_for_run,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
log = logging.getLogger("pmta-tester-worker")

_stop_event = threading.Event()
_active_runs: set[int] = set()
_active_lock = threading.Lock()


def _handle_signal(signum, _frame):
    log.info("Received signal %s, shutting down worker cleanly...", signum)
    _stop_event.set()


def _claim_and_run_queued() -> None:
    """Pick up queued test runs and execute them in background threads (max 2 concurrent runs)."""
    with _active_lock:
        if len(_active_runs) >= 2:
            return

    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id FROM test_runs
                WHERE status = 'queued'
                ORDER BY id ASC
                LIMIT 2
                """
            )
            rows = rows_to_list(cur.fetchall())

    for r in rows:
        run_id = int(r["id"])
        with _active_lock:
            if run_id in _active_runs or len(_active_runs) >= 2:
                continue
            _active_runs.add(run_id)

        def _runner(rid: int) -> None:
            try:
                log.info("Starting test run #%s", rid)
                execute_test_run(rid)
                log.info("Finished test run #%s", rid)
            except Exception as exc:
                log.exception("Test run #%s crashed: %s", rid, exc)
                try:
                    with get_app_conn() as c2:
                        with c2.cursor() as cur2:
                            cur2.execute(
                                "UPDATE test_runs SET status = 'failed', error_summary = %s, finished_at = NOW() WHERE id = %s",
                                (str(exc)[:500], rid),
                            )
                except Exception:
                    pass
            finally:
                with _active_lock:
                    _active_runs.discard(rid)

        t = threading.Thread(target=_runner, args=(run_id,), daemon=True, name=f"run-{run_id}")
        t.start()


def _check_schedules() -> None:
    """Evaluate enabled schedules and launch non-overlapping runs."""
    now = datetime.now(timezone.utc)
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("SELECT * FROM test_schedules WHERE enabled = TRUE ORDER BY id ASC")
            schedules = rows_to_list(cur.fetchall())

    for sch in schedules:
        sid = int(sch["id"])
        next_at_raw = sch.get("next_run_at")
        due = False
        if not next_at_raw:
            due = True
        else:
            try:
                next_dt = datetime.fromisoformat(str(next_at_raw).replace("Z", "+00:00"))
                if now >= next_dt:
                    due = True
            except Exception:
                due = True

        if not due:
            continue

        # Prevent duplicate overlapping run for the same schedule
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT COUNT(*) FROM test_runs WHERE schedule_id = %s AND status IN ('queued','running')",
                    (sid,),
                )
                if int(cur.fetchone()[0]) > 0:
                    continue

        # Compute next_run_at
        if sch.get("schedule_type") == "cron" and sch.get("cron_expr"):
            try:
                trig = CronTrigger.from_crontab(str(sch["cron_expr"]).strip(), timezone=timezone.utc)
                nxt = trig.get_next_fire_time(now, now)
            except Exception:
                nxt = now + timedelta(minutes=max(15, int(sch.get("interval_minutes") or 360)))
        else:
            nxt = now + timedelta(minutes=max(5, int(sch.get("interval_minutes") or 360)))

        try:
            run = create_test_run(
                name=f"[Scheduled] {sch['name']}",
                scope_type=str(sch.get("scope_type") or "full"),
                scope_filter=sch.get("scope_filter") or {},
                mailbox_ids=sch.get("mailbox_ids") or [],
                config=sch.get("config") or {},
                created_by="scheduler",
                schedule_id=sid,
            )
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE test_schedules SET last_run_at = NOW(), last_run_id = %s, next_run_at = %s WHERE id = %s",
                        (int(run["id"]), nxt, sid),
                    )
            log.info("Scheduled run #%s queued for schedule #%s (%s)", run["id"], sid, sch["name"])
        except Exception as exc:
            log.warning("Schedule #%s failed to queue: %s", sid, exc)
            with get_app_conn() as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE test_schedules SET next_run_at = %s WHERE id = %s",
                        (now + timedelta(minutes=30), sid),
                    )


def _check_delayed_verifications() -> None:
    """Re-verify recent smtp_accepted items (last 20 minutes) for late bounces or late mailbox delivery."""
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT DISTINCT run_id
                FROM test_items
                WHERE status IN ('smtp_accepted', 'deferred', 'timeout', 'running')
                  AND mailbox_verified = FALSE
                  AND created_at >= NOW() - INTERVAL '30 minutes'
                  AND created_at <= NOW() - INTERVAL '30 seconds'
                LIMIT 5
                """
            )
            rids = [int(r[0]) for r in (cur.fetchall() or [])]

    for rid in rids:
        with _active_lock:
            if rid in _active_runs:
                continue
        try:
            poll_accounting_for_run(rid, wait_sec=2)
            verify_mailboxes_for_run(rid, poll_sec=10)
        except Exception as exc:
            log.debug("Delayed verify error for run %s: %s", rid, exc)


def _check_auto_warmups() -> None:
    """Execute one daily warmup for auto_daily active bookmarks not yet run today."""
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, account_id, account_name FROM office_warmup_bookmarks
                WHERE status = 'active'
                  AND auto_daily = TRUE
                  AND warmup_list_id IS NOT NULL
                  AND current_day < target_days
                  AND (last_run_date IS NULL OR last_run_date < CURRENT_DATE)
                ORDER BY id ASC
                LIMIT 2
                """
            )
            due = rows_to_list(cur.fetchall())

    from app.discovery import is_office_account_paused

    for bm in due:
        paused, pname = is_office_account_paused(int(bm.get("account_id") or 0))
        if paused:
            log.info("Skipping daily warmup bookmark #%s — account %s is PAUSED", bm["id"], pname)
            continue
        try:
            log.info("Running automatic daily warmup for bookmark #%s (%s)", bm["id"], bm["account_name"])
            execute_warmup_day(int(bm["id"]))
        except Exception as exc:
            log.warning("Auto warmup bookmark #%s failed: %s", bm["id"], exc)


def _retention_cleanup() -> None:
    """Delete test runs older than configured retention_days (if > 0)."""
    try:
        settings = get_settings()
        days = int(settings.get("retention_days") or 90)
        if days <= 0:
            return
        with get_app_conn() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "DELETE FROM test_runs WHERE created_at < NOW() - (%s || ' days')::interval AND status IN ('completed','cancelled','failed')",
                    (str(days),),
                )
                if cur.rowcount:
                    log.info("Retention cleanup removed %s expired test run(s).", cur.rowcount)
    except Exception as exc:
        log.warning("Retention cleanup error: %s", exc)


def main() -> None:
    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    # Wait for DB readiness & initialize schema
    for _ in range(20):
        try:
            init_db()
            break
        except Exception as exc:
            log.warning("Waiting for DB: %s", exc)
            time.sleep(2)

    # Recover any runs stuck in 'running' from an abrupt container restart
    with get_app_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("UPDATE test_runs SET status = 'queued' WHERE status = 'running'")
            cur.execute("UPDATE office_auto_warmup_configs SET status = 'idle' WHERE status = 'running'")
            cur.execute("UPDATE office_auto_warmup_runs SET status = 'failed', error_text = 'Worker restarted mid-run', finished_at = NOW() WHERE status = 'running'")

    sched = BackgroundScheduler(timezone=timezone.utc)
    sched.add_job(_check_schedules, "interval", seconds=30, id="schedules", max_instances=1)
    sched.add_job(_check_delayed_verifications, "interval", seconds=90, id="delayed_verify", max_instances=1)
    sched.add_job(check_due_auto_warmups, "interval", seconds=60, id="auto_warmup", max_instances=1)
    sched.add_job(_retention_cleanup, "interval", hours=6, id="retention", max_instances=1)
    sched.start()
    log.info("PMTA Tester background worker & scheduler started (Auto Warmup enabled).")

    try:
        while not _stop_event.is_set():
            try:
                _claim_and_run_queued()
            except Exception as exc:
                log.exception("Worker loop error: %s", exc)
            _stop_event.wait(2.5)
    finally:
        sched.shutdown(wait=False)
        log.info("Worker stopped.")


if __name__ == "__main__":
    main()
    sys.exit(0)
