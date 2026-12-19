"""Professional multi-sheet Excel (.xlsx) report generator using openpyxl."""

from __future__ import annotations

import io
from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import Any

import openpyxl
import psycopg2.extras
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from app.config import FAILURE_STATUSES, STATUS_LABELS, SUCCESS_STATUSES
from app.db import get_app_conn, rows_to_list
from app.mailbox_verifier import classify_vade_level, parse_vade_headers

# Color Palette (Modern Navy / Slate / Semantic Accents)
NAVY_HEADER = "1E293B"
BLUE_ACCENT = "2563EB"
SUBHEADER_BG = "E2E8F0"
ZEBRA_BG = "F8FAFC"
BORDER_COLOR = "CBD5E1"

FILL_GREEN = PatternFill("solid", fgColor="DCFCE7")
FONT_GREEN = Font(name="Calibri", size=10, bold=True, color="166534")
FILL_AMBER = PatternFill("solid", fgColor="FEF3C7")
FONT_AMBER = Font(name="Calibri", size=10, bold=True, color="92400E")
FILL_BLUE = PatternFill("solid", fgColor="DBEAFE")
FONT_BLUE = Font(name="Calibri", size=10, bold=True, color="1E40AF")
FILL_RED = PatternFill("solid", fgColor="FEE2E2")
FONT_RED = Font(name="Calibri", size=10, bold=True, color="991B1B")
FILL_GRAY = PatternFill("solid", fgColor="F1F5F9")
FONT_GRAY = Font(name="Calibri", size=10, bold=False, color="475569")

HEADER_FILL = PatternFill("solid", fgColor=NAVY_HEADER)
HEADER_FONT = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
TITLE_FONT = Font(name="Calibri", size=15, bold=True, color="0F172A")
SECTION_FONT = Font(name="Calibri", size=12, bold=True, color="1E293B")
BODY_FONT = Font(name="Calibri", size=10, color="0F172A")
BOLD_FONT = Font(name="Calibri", size=10, bold=True, color="0F172A")
ZEBRA_FILL = PatternFill("solid", fgColor=ZEBRA_BG)

THIN_BORDER = Border(
    left=Side(style="thin", color=BORDER_COLOR),
    right=Side(style="thin", color=BORDER_COLOR),
    top=Side(style="thin", color=BORDER_COLOR),
    bottom=Side(style="thin", color=BORDER_COLOR),
)


def _status_style(status: str) -> tuple[PatternFill, Font]:
    st = str(status or "").lower()
    if st == "delivered_inbox":
        return FILL_GREEN, FONT_GREEN
    if st in ("delivered_spam", "delivered_unknown", "deferred"):
        return FILL_AMBER, FONT_AMBER
    if st == "smtp_accepted":
        return FILL_BLUE, FONT_BLUE
    if st in FAILURE_STATUSES:
        return FILL_RED, FONT_RED
    return FILL_GRAY, FONT_GRAY


def _pct_style(pct: float) -> tuple[PatternFill, Font]:
    if pct >= 85.0:
        return FILL_GREEN, FONT_GREEN
    if pct >= 50.0:
        return FILL_AMBER, FONT_AMBER
    return FILL_RED, FONT_RED


def _fmt_dt(val: Any) -> str:
    if not val:
        return ""
    s = str(val)
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return dt.strftime("%Y-%m-%d %H:%M:%S UTC")
    except Exception:
        return s[:19]


def _style_header_row(ws, row_idx: int, col_count: int) -> None:
    ws.row_dimensions[row_idx].height = 24
    for c in range(1, col_count + 1):
        cell = ws.cell(row=row_idx, column=c)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
        cell.border = THIN_BORDER


def _auto_fit_columns(ws, max_widths: dict[int, int] | None = None) -> None:
    max_widths = max_widths or {}
    for col in ws.columns:
        col_idx = col[0].column
        letter = get_column_letter(col_idx)
        longest = 10
        for cell in col:
            val = str(cell.value or "")
            line_len = max((len(line) for line in val.splitlines()), default=0)
            if line_len > longest:
                longest = line_len
        cap = max_widths.get(col_idx, 48)
        ws.column_dimensions[letter].width = max(12, min(longest + 3, cap))


def _query_filtered_items(filters: dict[str, Any]) -> list[dict[str, Any]]:
    where = []
    params: list[Any] = []

    report_type = str(filters.get("report_type") or "all").lower()
    if report_type == "failed":
        where.append("ti.status = ANY(%s)")
        params.append(list(FAILURE_STATUSES))
    elif report_type == "successful":
        where.append("ti.status = ANY(%s)")
        params.append(list(SUCCESS_STATUSES))
    elif report_type == "bounces":
        where.append("ti.status = 'bounced'")
    elif report_type == "smtp_errors":
        where.append("ti.status IN ('smtp_rejected','connection_failed','auth_failed','timeout','dns_failure','unknown_error')")
    elif report_type == "office":
        where.append("ti.vmta_type IN ('office','smtp') AND (ti.route_type LIKE 'office%' OR tr.scope_type = 'office')")

    if filters.get("run_id"):
        where.append("ti.run_id = %s")
        params.append(int(filters["run_id"]))
    if filters.get("server_id"):
        where.append("ti.server_id = %s")
        params.append(int(filters["server_id"]))
    if filters.get("vmta"):
        where.append("ti.vmta_name ILIKE %s")
        params.append(f"%{str(filters['vmta']).strip()}%")
    if filters.get("ip"):
        where.append("ti.sending_ip ILIKE %s")
        params.append(f"%{str(filters['ip']).strip()}%")
    if filters.get("provider"):
        where.append("LOWER(ti.destination_provider) = LOWER(%s)")
        params.append(str(filters["provider"]).strip())
    if filters.get("status"):
        where.append("ti.status = %s")
        params.append(str(filters["status"]).strip())
    if filters.get("date_from"):
        where.append("ti.created_at >= %s::timestamptz")
        params.append(str(filters["date_from"]).strip())
    if filters.get("date_to"):
        d_to = str(filters["date_to"]).strip()
        if len(d_to) == 10:
            d_to = d_to + "T23:59:59Z"
        where.append("ti.created_at <= %s::timestamptz")
        params.append(d_to)

    clause = ("WHERE " + " AND ".join(where)) if where else ""
    sql = f"""
        SELECT ti.*, tr.run_uid, tr.name AS run_name, tr.scope_type
        FROM test_items ti
        JOIN test_runs tr ON tr.id = ti.run_id
        {clause}
        ORDER BY ti.created_at DESC, ti.id DESC
        LIMIT 25000
    """
    with get_app_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(sql, params)
            return rows_to_list(cur.fetchall())


def build_excel_report(filters: dict[str, Any]) -> tuple[bytes, str]:
    """Build 5-sheet styled Excel workbook and return (xlsx_bytes, filename)."""
    items = _query_filtered_items(filters)
    report_type = str(filters.get("report_type") or "all").lower()
    now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    ts_file = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")

    wb = openpyxl.Workbook()

    # =========================================================================
    # SHEET 1: EXECUTIVE SUMMARY
    # =========================================================================
    ws1 = wb.active
    ws1.title = "Executive Summary"
    ws1.views.sheetView[0].showGridLines = True

    total = len(items)
    inbox_cnt = sum(1 for x in items if x["status"] == "delivered_inbox")
    spam_cnt = sum(1 for x in items if x["status"] == "delivered_spam")
    unk_pl_cnt = sum(1 for x in items if x["status"] == "delivered_unknown")
    verified_deliv = inbox_cnt + spam_cnt + unk_pl_cnt
    smtp_acc_cnt = sum(1 for x in items if x["status"] == "smtp_accepted")
    bounced_cnt = sum(1 for x in items if x["status"] == "bounced")
    error_cnt = sum(1 for x in items if x["status"] in (FAILURE_STATUSES - {"bounced"}))
    pending_cnt = sum(1 for x in items if x["status"] in ("queued", "running", "deferred"))

    servers_set = {x["server_name"] or str(x["server_id"]) for x in items}
    vmtas_set = {x["vmta_name"] for x in items if x.get("vmta_name")}
    ips_set = {x["sending_ip"] for x in items if x.get("sending_ip")}

    success_rate = round((verified_deliv / total) * 100.0, 2) if total else 0.0
    inbox_rate = round((inbox_cnt / total) * 100.0, 2) if total else 0.0
    bounce_rate = round((bounced_cnt / total) * 100.0, 2) if total else 0.0
    error_rate = round((error_cnt / total) * 100.0, 2) if total else 0.0

    ws1["A1"] = "PowerMTA Deliverability & Testing Report"
    ws1["A1"].font = TITLE_FONT
    ws1["A2"] = f"Generated: {now_str}  |  Report Type: {report_type.upper()}  |  Filters: {filters.get('date_from') or 'All'} to {filters.get('date_to') or 'Now'}"
    ws1["A2"].font = Font(name="Calibri", size=10, italic=True, color="475569")

    ws1["A4"] = "Executive KPI Summary"
    ws1["A4"].font = SECTION_FONT

    kpi_headers = ["Metric", "Value", "Notes"]
    for idx, h in enumerate(kpi_headers, start=1):
        ws1.cell(row=5, column=idx, value=h)
    _style_header_row(ws1, 5, 3)

    kpi_rows = [
        ("Total Tests Performed", total, "All test executions matching report filters"),
        ("Verified Mailbox Deliveries", verified_deliv, "Inbox + Spam + Placement Unknown (confirmed via mailbox evidence)"),
        ("Delivered to Inbox", inbox_cnt, f"Inbox Rate: {inbox_rate:.2f}%"),
        ("Delivered to Spam", spam_cnt, "Verified in destination Spam / Junk folder"),
        ("Delivered, Placement Unknown", unk_pl_cnt, "Verified received in destination mailbox, folder ambiguous"),
        ("SMTP Accepted (Awaiting Confirmation)", smtp_acc_cnt, "Remote MX returned 250 OK; mailbox placement not yet verified"),
        ("Bounced", bounced_cnt, f"Bounce Rate: {bounce_rate:.2f}%"),
        ("SMTP / Connection / Auth / DNS Errors", error_cnt, f"Error Rate: {error_rate:.2f}%"),
        ("Pending / Deferred", pending_cnt, "Queued, running, or transiently deferred"),
        ("Verified Delivery Success Rate (%)", f"{success_rate:.2f}%", "Verified mailbox deliveries / Total tests"),
        ("Total Servers Tested", len(servers_set), ", ".join(sorted(servers_set)[:12])),
        ("Total VMTAs Tested", len(vmtas_set), "Distinct PowerMTA virtual MTAs"),
        ("Total Unique Sending IPs Tested", len(ips_set), "Distinct IPv4/IPv6 sending addresses"),
    ]
    for r_offset, (m, v, note) in enumerate(kpi_rows, start=6):
        ws1.cell(row=r_offset, column=1, value=m).font = BOLD_FONT
        c_val = ws1.cell(row=r_offset, column=2, value=v)
        c_val.font = BOLD_FONT
        c_val.alignment = Alignment(horizontal="right")
        ws1.cell(row=r_offset, column=3, value=note).font = BODY_FONT
        for col_i in range(1, 4):
            cell = ws1.cell(row=r_offset, column=col_i)
            cell.border = THIN_BORDER
            if r_offset % 2 == 1:
                cell.fill = ZEBRA_FILL

    # Status breakdown table on Sheet 1
    ws1["A21"] = "Detailed Status Breakdown"
    ws1["A21"].font = SECTION_FONT
    for idx, h in enumerate(["Status", "Count", "Share (%)"], start=1):
        ws1.cell(row=22, column=idx, value=h)
    _style_header_row(ws1, 22, 3)

    status_counts = Counter(x["status"] for x in items)
    r_cur = 23
    for st_key, st_label in STATUS_LABELS.items():
        cnt = status_counts.get(st_key, 0)
        if cnt == 0 and st_key in ("queued", "running", "deferred", "cancelled"):
            continue
        share = round((cnt / total) * 100.0, 2) if total else 0.0
        c1 = ws1.cell(row=r_cur, column=1, value=st_label)
        fill, fnt = _status_style(st_key)
        c1.fill = fill
        c1.font = fnt
        c1.border = THIN_BORDER
        c2 = ws1.cell(row=r_cur, column=2, value=cnt)
        c2.font = BODY_FONT
        c2.alignment = Alignment(horizontal="right")
        c2.border = THIN_BORDER
        c3 = ws1.cell(row=r_cur, column=3, value=f"{share:.2f}%")
        c3.font = BODY_FONT
        c3.alignment = Alignment(horizontal="right")
        c3.border = THIN_BORDER
        r_cur += 1

    ws1.freeze_panes = "A6"
    _auto_fit_columns(ws1, {1: 40, 2: 22, 3: 65})

    # =========================================================================
    # SHEET 2: DETAILED TEST RESULTS
    # =========================================================================
    ws2 = wb.create_sheet("Detailed Test Results")
    det_headers = [
        "Test ID",
        "Date",
        "Server",
        "VMTA",
        "VMTA Type",
        "Route Type",
        "Sending IP",
        "SMTP User / Sender",
        "Destination Mailbox",
        "Provider",
        "SMTP Status",
        "SMTP Response Code",
        "Enhanced Status Code",
        "Final Delivery Status",
        "Inbox/Spam Placement",
        "SCL",
        "Vade Score",
        "Vade Verdict",
        "Vade Status",
        "Vade Malware",
        "Bounce Category",
        "Bounce Reason",
        "Error Details / DSN",
        "Message ID",
    ]
    for idx, h in enumerate(det_headers, start=1):
        ws2.cell(row=1, column=idx, value=h)
    _style_header_row(ws2, 1, len(det_headers))

    for r_i, it in enumerate(items, start=2):
        st = it.get("status") or ""
        ev = it.get("mailbox_evidence") or {}
        if isinstance(ev, str):
            import json as _json
            try:
                ev = _json.loads(ev)
            except Exception:
                ev = {}
        vp = parse_vade_headers(raw_headers=str(ev.get("raw_headers") or ""))
        v_score = ev.get("vade_score") if ev.get("vade_score") is not None else vp.get("vade_score")
        v_verdict = str(ev.get("vade_verdict") or vp.get("vade_verdict") or "")
        v_status = str(ev.get("vade_status") or vp.get("vade_status") or "")
        v_malware = str(ev.get("vade_malware") or vp.get("vade_malware") or "")
        v_lvl = str(ev.get("vade_level") or "") or classify_vade_level(
            int(v_score) if v_score is not None and str(v_score) != "" else None,
            v_verdict,
            v_status,
            v_malware,
        )
        scl_val = ev.get("scl")
        placement = (
            "Inbox" if st == "delivered_inbox"
            else ("Spam/Junk" if st == "delivered_spam"
                  else ("Unknown" if st == "delivered_unknown"
                        else ("Awaiting Verification" if st == "smtp_accepted" else "N/A")))
        )
        row_vals = [
            it.get("test_uid", ""),
            _fmt_dt(it.get("created_at")),
            it.get("server_name", ""),
            it.get("vmta_name", ""),
            it.get("vmta_type", ""),
            it.get("route_type", ""),
            it.get("sending_ip", ""),
            it.get("smtp_user") or it.get("sending_domain", ""),
            it.get("destination_email", ""),
            it.get("destination_provider", ""),
            it.get("smtp_stage_status", ""),
            it.get("smtp_code", ""),
            it.get("enhanced_status_code", ""),
            STATUS_LABELS.get(st, st),
            placement,
            scl_val if scl_val is not None else "",
            v_score if v_score is not None else "",
            v_verdict,
            v_status,
            v_malware,
            it.get("bounce_category", ""),
            it.get("bounce_reason", ""),
            it.get("dsn_raw") or it.get("remote_server_response") or it.get("error_log", ""),
            it.get("message_id", ""),
        ]
        for c_i, val in enumerate(row_vals, start=1):
            cell = ws2.cell(row=r_i, column=c_i, value=val)
            cell.font = BODY_FONT
            cell.border = THIN_BORDER
            cell.alignment = Alignment(vertical="top", wrap_text=(c_i in (22, 23)))
            if r_i % 2 == 1:
                cell.fill = ZEBRA_FILL
            if c_i == 14:
                fl, fn = _status_style(st)
                cell.fill = fl
                cell.font = fn
            elif c_i in (17, 18, 19) and v_lvl:
                if v_lvl == "clean":
                    cell.fill, cell.font = FILL_GREEN, FONT_GREEN
                elif v_lvl == "warn":
                    cell.fill, cell.font = FILL_AMBER, FONT_AMBER
                else:
                    cell.fill, cell.font = FILL_RED, FONT_RED
            elif c_i == 20 and v_malware:
                if v_malware.strip().lower() in ("clean", "none", "ok"):
                    cell.fill, cell.font = FILL_GREEN, FONT_GREEN
                else:
                    cell.fill, cell.font = FILL_RED, FONT_RED

    ws2.freeze_panes = "A2"
    ws2.auto_filter.ref = f"A1:{get_column_letter(len(det_headers))}{max(1, len(items) + 1)}"
    _auto_fit_columns(ws2, {1: 24, 2: 22, 4: 34, 8: 32, 9: 28, 14: 30, 22: 42, 23: 55, 24: 36})

    # =========================================================================
    # SHEET 3: IP PERFORMANCE
    # =========================================================================
    ws3 = wb.create_sheet("IP Performance")
    ip_headers = [
        "Sending IP",
        "Server",
        "VMTA",
        "VMTA Type",
        "Route Type",
        "Total Tests",
        "Verified Deliveries",
        "Inbox",
        "Spam",
        "SMTP Accepted",
        "Bounces",
        "Errors",
        "Success (%)",
        "Last Test Date",
        "Most Recent Response / DSN",
    ]
    for idx, h in enumerate(ip_headers, start=1):
        ws3.cell(row=1, column=idx, value=h)
    _style_header_row(ws3, 1, len(ip_headers))

    ip_agg: dict[tuple[str, str, str], dict[str, Any]] = {}
    for it in items:
        key = (it.get("sending_ip") or "", it.get("server_name") or "", it.get("vmta_name") or "")
        entry = ip_agg.get(key)
        if not entry:
            entry = {
                "ip": key[0],
                "server": key[1],
                "vmta": key[2],
                "vmta_type": it.get("vmta_type") or "",
                "route_type": it.get("route_type") or "",
                "total": 0,
                "deliv": 0,
                "inbox": 0,
                "spam": 0,
                "smtp_acc": 0,
                "bounces": 0,
                "errors": 0,
                "last_test": _fmt_dt(it.get("created_at")),
                "last_resp": (it.get("dsn_raw") or it.get("remote_server_response") or it.get("smtp_response") or "")[:300],
            }
            ip_agg[key] = entry
        st = it.get("status") or ""
        entry["total"] += 1
        if st in SUCCESS_STATUSES:
            entry["deliv"] += 1
        if st == "delivered_inbox":
            entry["inbox"] += 1
        elif st == "delivered_spam":
            entry["spam"] += 1
        elif st == "smtp_accepted":
            entry["smtp_acc"] += 1
        elif st == "bounced":
            entry["bounces"] += 1
        elif st in FAILURE_STATUSES:
            entry["errors"] += 1

    ip_list = sorted(ip_agg.values(), key=lambda x: (x["server"], x["ip"], x["vmta"]))
    for r_i, e in enumerate(ip_list, start=2):
        pct = round((e["deliv"] / e["total"]) * 100.0, 2) if e["total"] else 0.0
        vals = [
            e["ip"], e["server"], e["vmta"], e["vmta_type"], e["route_type"],
            e["total"], e["deliv"], e["inbox"], e["spam"], e["smtp_acc"],
            e["bounces"], e["errors"], f"{pct:.2f}%", e["last_test"], e["last_resp"],
        ]
        for c_i, val in enumerate(vals, start=1):
            cell = ws3.cell(row=r_i, column=c_i, value=val)
            cell.font = BODY_FONT
            cell.border = THIN_BORDER
            if c_i in range(6, 14):
                cell.alignment = Alignment(horizontal="right")
            if r_i % 2 == 1:
                cell.fill = ZEBRA_FILL
            if c_i == 13:
                fl, fn = _pct_style(pct)
                cell.fill = fl
                cell.font = fn

    ws3.freeze_panes = "A2"
    ws3.auto_filter.ref = f"A1:{get_column_letter(len(ip_headers))}{max(1, len(ip_list) + 1)}"
    _auto_fit_columns(ws3, {3: 36, 15: 55})

    # =========================================================================
    # SHEET 4: SERVER PERFORMANCE
    # =========================================================================
    ws4 = wb.create_sheet("Server Performance")
    srv_headers = [
        "Server",
        "Server IP",
        "VMTAs Tested",
        "Unique IPs Tested",
        "Total Tests",
        "Verified Deliveries",
        "Inbox",
        "Spam",
        "SMTP Accepted",
        "Bounces",
        "Errors",
        "Success (%)",
        "Bounce (%)",
        "Last Test Date",
    ]
    for idx, h in enumerate(srv_headers, start=1):
        ws4.cell(row=1, column=idx, value=h)
    _style_header_row(ws4, 1, len(srv_headers))

    srv_agg: dict[str, dict[str, Any]] = {}
    for it in items:
        sname = it.get("server_name") or str(it.get("server_id"))
        e = srv_agg.get(sname)
        if not e:
            e = {
                "server": sname,
                "server_ip": it.get("server_ip") or "",
                "vmtas": set(),
                "ips": set(),
                "total": 0,
                "deliv": 0,
                "inbox": 0,
                "spam": 0,
                "smtp_acc": 0,
                "bounces": 0,
                "errors": 0,
                "last_test": _fmt_dt(it.get("created_at")),
            }
            srv_agg[sname] = e
        if it.get("vmta_name"):
            e["vmtas"].add(it["vmta_name"])
        if it.get("sending_ip"):
            e["ips"].add(it["sending_ip"])
        st = it.get("status") or ""
        e["total"] += 1
        if st in SUCCESS_STATUSES:
            e["deliv"] += 1
        if st == "delivered_inbox":
            e["inbox"] += 1
        elif st == "delivered_spam":
            e["spam"] += 1
        elif st == "smtp_accepted":
            e["smtp_acc"] += 1
        elif st == "bounced":
            e["bounces"] += 1
        elif st in FAILURE_STATUSES:
            e["errors"] += 1

    srv_list = sorted(srv_agg.values(), key=lambda x: x["server"])
    for r_i, e in enumerate(srv_list, start=2):
        spct = round((e["deliv"] / e["total"]) * 100.0, 2) if e["total"] else 0.0
        bpct = round((e["bounces"] / e["total"]) * 100.0, 2) if e["total"] else 0.0
        vals = [
            e["server"], e["server_ip"], len(e["vmtas"]), len(e["ips"]),
            e["total"], e["deliv"], e["inbox"], e["spam"], e["smtp_acc"],
            e["bounces"], e["errors"], f"{spct:.2f}%", f"{bpct:.2f}%", e["last_test"],
        ]
        for c_i, val in enumerate(vals, start=1):
            cell = ws4.cell(row=r_i, column=c_i, value=val)
            cell.font = BODY_FONT
            cell.border = THIN_BORDER
            if c_i in range(3, 14):
                cell.alignment = Alignment(horizontal="right")
            if r_i % 2 == 1:
                cell.fill = ZEBRA_FILL
            if c_i == 12:
                fl, fn = _pct_style(spct)
                cell.fill = fl
                cell.font = fn

    ws4.freeze_panes = "A2"
    ws4.auto_filter.ref = f"A1:{get_column_letter(len(srv_headers))}{max(1, len(srv_list) + 1)}"
    _auto_fit_columns(ws4)

    # =========================================================================
    # SHEET 5: ERROR & BOUNCE ANALYSIS
    # =========================================================================
    ws5 = wb.create_sheet("Error & Bounce Analysis")
    err_headers = [
        "Failure Status",
        "Bounce Category",
        "SMTP Code",
        "Enhanced Code",
        "Occurrences",
        "Affected Servers",
        "Affected IPs",
        "Sample Remote DSN / Error Reason",
    ]
    for idx, h in enumerate(err_headers, start=1):
        ws5.cell(row=1, column=idx, value=h)
    _style_header_row(ws5, 1, len(err_headers))

    err_groups: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    for it in items:
        st = it.get("status") or ""
        if st not in FAILURE_STATUSES:
            continue
        key = (
            st,
            it.get("bounce_category") or "unspecified",
            it.get("smtp_code") or "-",
            it.get("enhanced_status_code") or "-",
        )
        g = err_groups.get(key)
        if not g:
            g = {
                "status": st,
                "cat": key[1],
                "code": key[2],
                "enh": key[3],
                "count": 0,
                "servers": set(),
                "ips": set(),
                "sample": (it.get("dsn_raw") or it.get("bounce_reason") or it.get("error_log") or "")[:450],
            }
            err_groups[key] = g
        g["count"] += 1
        if it.get("server_name"):
            g["servers"].add(it["server_name"])
        if it.get("sending_ip"):
            g["ips"].add(it["sending_ip"])

    err_list = sorted(err_groups.values(), key=lambda x: x["count"], reverse=True)
    for r_i, g in enumerate(err_list, start=2):
        vals = [
            STATUS_LABELS.get(g["status"], g["status"]),
            g["cat"],
            g["code"],
            g["enh"],
            g["count"],
            ", ".join(sorted(g["servers"])[:8]),
            len(g["ips"]),
            g["sample"],
        ]
        for c_i, val in enumerate(vals, start=1):
            cell = ws5.cell(row=r_i, column=c_i, value=val)
            cell.font = BODY_FONT
            cell.border = THIN_BORDER
            cell.alignment = Alignment(vertical="top", wrap_text=(c_i == 8))
            if c_i in (5, 7):
                cell.alignment = Alignment(horizontal="right", vertical="top")
            if r_i % 2 == 1:
                cell.fill = ZEBRA_FILL
            if c_i == 1:
                cell.fill = FILL_RED
                cell.font = FONT_RED

    ws5.freeze_panes = "A2"
    ws5.auto_filter.ref = f"A1:{get_column_letter(len(err_headers))}{max(1, len(err_list) + 1)}"
    _auto_fit_columns(ws5, {8: 70})

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    filename = f"pmta_deliverability_{report_type}_{ts_file}.xlsx"
    return buf.getvalue(), filename
