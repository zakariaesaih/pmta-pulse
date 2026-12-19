"""Telegram notifications for PMTA Pulse (Auto Warmup daily reports & finish alerts)."""

from __future__ import annotations

import html
import logging
from typing import Any

import requests

from app.db import get_settings, update_settings

log = logging.getLogger(__name__)


def get_telegram_config(*, include_token: bool = False) -> dict[str, Any]:
    s = get_settings()
    tok = str(s.get("telegram_bot_token") or "").strip()
    cid = str(s.get("telegram_chat_id") or "").strip()
    out: dict[str, Any] = {
        "token_configured": bool(tok),
        "token_masked": (f"{tok[:8]}…{tok[-4:]}" if len(tok) > 14 else ("***" if tok else "")),
        "chat_id": cid,
        "enabled": bool(tok and cid),
        "tg_warmup_daily": bool(s.get("tg_warmup_daily", True)),
        "tg_warmup_finished": bool(s.get("tg_warmup_finished", True)),
        "tg_warmup_errors": bool(s.get("tg_warmup_errors", True)),
    }
    if include_token:
        out["bot_token"] = tok
    return out


def save_telegram_config(data: dict[str, Any]) -> dict[str, Any]:
    updates: dict[str, Any] = {}
    if "bot_token" in data:
        tok = str(data.get("bot_token") or "").strip()
        if tok or data.get("clear_token"):
            updates["telegram_bot_token"] = tok
    if "chat_id" in data:
        updates["telegram_chat_id"] = str(data.get("chat_id") or "").strip()
    if "tg_warmup_daily" in data:
        updates["tg_warmup_daily"] = bool(data.get("tg_warmup_daily"))
    if "tg_warmup_finished" in data:
        updates["tg_warmup_finished"] = bool(data.get("tg_warmup_finished"))
    if "tg_warmup_errors" in data:
        updates["tg_warmup_errors"] = bool(data.get("tg_warmup_errors"))
    if updates:
        update_settings(updates)
    return get_telegram_config(include_token=False)


def _tg_request(
    token: str,
    method: str,
    payload: dict[str, Any] | None = None,
    timeout: int = 10,
) -> tuple[bool, dict[str, Any], str]:
    tok = str(token or "").strip()
    if not tok:
        return False, {}, "Telegram Bot Token is not configured"
    url = f"https://api.telegram.org/bot{tok}/{method}"
    try:
        if payload is not None:
            resp = requests.post(url, data=payload, timeout=timeout)
        else:
            resp = requests.get(url, timeout=timeout)
        try:
            body = resp.json()
        except Exception:
            body = {}
        if resp.status_code == 200 and body.get("ok"):
            return True, body, ""
        return False, body, str(body.get("description") or f"HTTP {resp.status_code}")[:240]
    except Exception as exc:
        return False, {}, str(exc)[:240]


def detect_telegram_chats(bot_token: str = "") -> dict[str, Any]:
    cfg = get_telegram_config(include_token=True)
    tok = str(bot_token or "").strip() or str(cfg.get("bot_token") or "").strip()
    if not tok:
        return {"ok": False, "error": "Enter your Telegram Bot Token first.", "chats": []}
    ok_me, me_data, err_me = _tg_request(tok, "getMe", timeout=8)
    if not ok_me:
        return {"ok": False, "error": f"Invalid Bot Token: {err_me}", "chats": []}
    bot_info = me_data.get("result") or {}
    ok_u, u_data, err_u = _tg_request(tok, "getUpdates", {"limit": 50}, timeout=10)
    if not ok_u:
        return {"ok": False, "error": err_u, "bot": bot_info.get("username") or "", "chats": []}

    chats: dict[str, dict[str, Any]] = {}
    for item in u_data.get("result") or []:
        if not isinstance(item, dict):
            continue
        for key in ("message", "channel_post", "my_chat_member", "edited_message"):
            obj = item.get(key) or {}
            ch = obj.get("chat") if isinstance(obj, dict) else None
            if isinstance(ch, dict) and ch.get("id") is not None:
                cid = str(ch["id"])
                title = str(ch.get("title") or "").strip()
                if not title:
                    parts = [str(ch.get("first_name") or "").strip(), str(ch.get("last_name") or "").strip()]
                    title = " ".join(p for p in parts if p) or str(ch.get("username") or cid)
                chats[cid] = {
                    "chat_id": cid,
                    "type": str(ch.get("type") or ""),
                    "title": title,
                }
    return {
        "ok": True,
        "bot_username": str(bot_info.get("username") or ""),
        "bot_name": str(bot_info.get("first_name") or ""),
        "chats": list(chats.values()),
    }


def send_telegram_message(
    text: str,
    *,
    bot_token: str = "",
    chat_id: str = "",
) -> tuple[bool, str]:
    cfg = get_telegram_config(include_token=True)
    tok = str(bot_token or "").strip() or str(cfg.get("bot_token") or "").strip()
    cid = str(chat_id or "").strip() or str(cfg.get("chat_id") or "").strip()
    if not tok or not cid:
        return False, "Telegram Bot Token or Chat ID is not configured"
    ok, _data, err = _tg_request(
        tok,
        "sendMessage",
        {
            "chat_id": cid,
            "text": text,
            "parse_mode": "HTML",
            "disable_web_page_preview": "true",
        },
        timeout=10,
    )
    if not ok:
        log.warning("PMTA Pulse Telegram send failed: %s", err)
    return ok, err


def send_test_notification(*, bot_token: str = "", chat_id: str = "") -> dict[str, Any]:
    msg = (
        "🔔 <b>PMTA Pulse · Telegram Connected</b>\n\n"
        "You will receive:\n"
        "• Daily Auto Warmup reports (e.g. <code>Account X · Day 6 · 320/320 · Completed</code>)\n"
        "• Warmup Finish alerts when an account finishes its schedule so you can mark it Warmed Up or continue with new config"
    )
    ok, err = send_telegram_message(msg, bot_token=bot_token, chat_id=chat_id)
    return {"ok": ok, "error": err}


def notify_auto_warmup_daily(
    *,
    account_name: str,
    day_number: int,
    target_days: int,
    sent_count: int,
    target_volume: int,
    status: str,
    users_used: int = 0,
    max_per_user: int = 0,
    winning_domain: str = "",
    note: str = "",
) -> None:
    """Send daily Auto Warmup cycle report to PMTA Pulse Telegram chat."""
    try:
        cfg = get_telegram_config(include_token=True)
        if not cfg.get("enabled"):
            return
        st = str(status or "").strip().lower()
        is_err = st in ("failed", "aborted_spam", "error")
        if is_err and not cfg.get("tg_warmup_errors", True):
            return
        if not is_err and not cfg.get("tg_warmup_daily", True):
            return

        if st == "completed":
            icon, label = "✅", "Completed"
        elif st == "partial":
            icon, label = "⚠️", f"Partial ({sent_count}/{target_volume})"
        elif st == "aborted_spam":
            icon, label = "🚫", "Aborted (Spam)"
        else:
            icon, label = "❌", "Failed"

        day_txt = f"Day {day_number}/{target_days}" if int(target_days or 0) > 0 else f"Day {day_number}"
        lines = [
            f"{icon} <b>PMTA Pulse · Auto Warmup Daily Report</b>",
            "",
            f"<b>Account:</b> {html.escape(str(account_name or 'Unknown'))}",
            f"<b>Progress:</b> {html.escape(day_txt)} · <b>{int(sent_count or 0)}/{int(target_volume or 0)}</b> · <b>{html.escape(label)}</b>",
        ]
        if users_used:
            cap_txt = f" (≤{int(max_per_user)}/u)" if max_per_user else ""
            lines.append(f"<b>Users:</b> {int(users_used)} user(s){cap_txt}")
        if winning_domain:
            lines.append(f"<b>Domain:</b> <code>{html.escape(str(winning_domain))}</code>")
        if note:
            lines.append(f"<b>Note:</b> {html.escape(str(note)[:240])}")

        send_telegram_message("\n".join(lines))
    except Exception as exc:
        log.warning("notify_auto_warmup_daily failed: %s", exc)


def notify_warmup_completed(
    *,
    account_name: str,
    completed_days: int = 0,
    target_days: int = 0,
    source: str = "auto_finished",
    total_sent: int = 0,
) -> None:
    """Send notification when an Office account finishes warmup (or is marked Warmed Up)."""
    try:
        cfg = get_telegram_config(include_token=True)
        if not cfg.get("enabled") or not cfg.get("tg_warmup_finished", True):
            return

        src = str(source or "auto_finished").strip().lower()
        acc_html = html.escape(str(account_name or "Unknown"))

        if src in ("manual", "manual_marked", "warmed_up"):
            lines = [
                "✅ <b>PMTA Pulse · Marked as Warmed Up</b>",
                "",
                f"<b>Account:</b> {acc_html}",
                "<b>Status:</b> Warmed Up ✅",
                "<b>Schedule:</b> Confirmed Warmed Up and ready for sending.",
            ]
        else:
            lines = [
                "🏁 <b>PMTA Pulse · Warmup Finish</b>",
                "",
                f"<b>Account:</b> {acc_html}",
                "<b>Status:</b> Finished Warmup (Awaiting Your Decision)",
            ]
            if completed_days and target_days:
                lines.append(f"<b>Schedule:</b> Completed Day {int(completed_days)}/{int(target_days)}")
            elif completed_days:
                lines.append(f"<b>Schedule:</b> Completed Day {int(completed_days)}")
            if int(total_sent or 0) > 0:
                lines.append(f"<b>Total Warmup Sent:</b> {int(total_sent):,}")
            lines.append(
                "<b>Next Step:</b> Open PMTA Pulse → Office 365 to <b>Mark as Warmed Up</b> "
                "or <b>Continue Warming Up</b> with a new configuration."
            )

        send_telegram_message("\n".join(lines))
    except Exception as exc:
        log.warning("notify_warmup_completed failed: %s", exc)
