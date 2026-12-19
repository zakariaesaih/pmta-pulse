"""Header Deliverability Linter & Live Rendered Header Preview for PMTA Pulse."""

from __future__ import annotations

import re
from typing import Any


_RISKY_XMAILERS = (
    "phpmailer",
    "swiftmailer",
    "pmta-deliverability",
    "python",
    "nodemailer",
    "massmail",
    "bulkmail",
    "sendblaster",
    "interspire",
    "powermta",
)

_SINGLETON_HEADERS = frozenset({
    "from",
    "subject",
    "date",
    "message-id",
    "mime-version",
    "content-type",
    "return-path",
})

_SPAM_SUBJECT_WORDS = (
    "free money",
    "act now",
    "100% free",
    "click here",
    "winner",
    "urgent action",
    "congratulations",
    "guaranteed",
)


def _extract_domain(addr: str) -> str:
    s = str(addr or "").strip()
    m = re.search(r"<([^>]+)>", s)
    if m:
        s = m.group(1).strip()
    if "@" in s:
        dom = s.split("@", 1)[1].strip().lower().strip("> ")
        if dom and not dom.startswith("["):
            return dom
    return ""


def lint_header_config(cfg: dict[str, Any], *, test_mode: str = "pmta") -> dict[str, Any]:
    """Inspect Header Format + envelope settings for common deliverability & RFC pitfalls."""
    header_format = str(cfg.get("header_format") or "")
    x_mailer = str(cfg.get("x_mailer") or "").strip()
    from_email = str(cfg.get("from_email") or "").strip()
    return_path = str(cfg.get("return_path") or "").strip()
    bounce_email = str(cfg.get("bounce_email") or "").strip()
    subject = str(cfg.get("subject") or "").strip()
    body_text = str(cfg.get("body_raw") or cfg.get("body_text") or "")
    mode = str(test_mode or "pmta").lower()

    issues: list[dict[str, Any]] = []
    score = 100

    def _add(severity: str, code: str, title: str, detail: str, penalty: int = 0, fix_action: str = "") -> None:
        nonlocal score
        score = max(0, score - penalty)
        issues.append({
            "severity": severity,  # 'error' | 'warn' | 'info'
            "code": code,
            "title": title,
            "detail": detail,
            "fix_action": fix_action,
        })

    # Parse raw header lines
    header_counts: dict[str, int] = {}
    header_values: dict[str, list[str]] = {}
    malformed_lines: list[str] = []

    for raw_line in header_format.replace("\r\n", "\n").split("\n"):
        if not raw_line.strip():
            continue
        if raw_line[0] in (" ", "\t"):
            continue
        if ":" not in raw_line:
            malformed_lines.append(raw_line[:60])
            continue
        hname, hval = raw_line.split(":", 1)
        hname_clean = hname.strip()
        if not hname_clean or " " in hname_clean:
            malformed_lines.append(raw_line[:60])
            continue
        hlow = hname_clean.lower()
        header_counts[hlow] = header_counts.get(hlow, 0) + 1
        header_values.setdefault(hlow, []).append(hval.strip())

    if malformed_lines:
        _add(
            "error",
            "malformed_header",
            f"{len(malformed_lines)} malformed header line(s)",
            f"Lines missing valid 'Header: value' syntax: {', '.join(malformed_lines[:2])}",
            penalty=20,
        )

    # Check duplicate singleton headers
    dups = [h for h in _SINGLETON_HEADERS if header_counts.get(h, 0) > 1]
    if dups:
        _add(
            "error",
            "duplicate_headers",
            f"Duplicate header(s): {', '.join(sorted(dups))}",
            "RFC 5322 forbids duplicate singleton headers (Gmail & Yahoo penalize or reject duplicates).",
            penalty=20,
        )

    # Check X-Mailer spam fingerprint
    xmailer_in_hdr = header_counts.get("x-mailer", 0) > 0
    xmailer_effective = ""
    if xmailer_in_hdr:
        raw_xm = " ".join(header_values.get("x-mailer", []))
        xmailer_effective = raw_xm.replace("[x_mailer]", x_mailer).replace("__XMailer", x_mailer).strip()
    if xmailer_in_hdr:
        low_xm = xmailer_effective.lower()
        if any(sig in low_xm for sig in _RISKY_XMAILERS):
            _add(
                "warn",
                "risky_xmailer",
                f"Spam-fingerprinted X-Mailer ({xmailer_effective or 'phpmailer'})",
                "PHPMailer / bulk-mailer X-Mailer headers are heavily fingerprinted by Gmail & Outlook spam filters. Removing X-Mailer usually improves inbox placement.",
                penalty=15,
                fix_action="strip_xmailer",
            )
        else:
            _add(
                "info",
                "xmailer_present",
                "X-Mailer header included",
                "Most clean modern senders omit X-Mailer entirely unless imitating a specific mail client.",
                penalty=2,
                fix_action="strip_xmailer",
            )

    # Check Office 365 Message-ID rule
    if mode == "office" and header_counts.get("message-id", 0) > 0:
        _add(
            "warn",
            "office_custom_msgid",
            "Custom Message-ID in Office 365 mode",
            "Omitting Message-ID lets Exchange Online generate its authentic native Office 365 Message-ID.",
            penalty=10,
            fix_action="strip_msgid",
        )

    # Check missing core RFC headers (only if header_format is non-empty)
    if header_format.strip():
        missing_core = [h.title() for h in ("from", "to", "subject", "date") if h not in header_counts]
        if missing_core:
            _add(
                "warn",
                "missing_core_headers",
                f"Missing core header(s): {', '.join(missing_core)}",
                "PMTA Pulse will auto-insert missing required headers, but defining them explicitly keeps your template predictable.",
                penalty=8,
            )

    # Check DMARC alignment between From (read from Header Format or optional from_email) and Return-Path
    from_hdr_val = " ".join(header_values.get("from", []))
    from_dom = _extract_domain(from_hdr_val) or _extract_domain(from_email)
    env_dom = _extract_domain(return_path or bounce_email)
    if from_dom and env_dom and from_dom != env_dom and not from_dom.endswith("." + env_dom) and not env_dom.endswith("." + from_dom):
        _add(
            "error",
            "dmarc_alignment",
            f"SPF/DMARC domain mismatch ({from_dom} vs {env_dom})",
            "Your From domain does not align with your Return-Path domain. Strict DMARC policies will fail SPF alignment.",
            penalty=25,
        )

    # Check MIME boundary consistency
    ct_vals = " ".join(header_values.get("content-type", []))
    body_mode_val = str(cfg.get("body_mode") or "text").strip().lower()
    if "multipart/" in ct_vals.lower() and "boundary=" in ct_vals.lower() and "--" not in body_text:
        if body_mode_val != "multipart":
            _add(
                "warn",
                "boundary_missing_in_body",
                "Multipart header without Multipart mode or '--boundary' markers",
                "Switch Message mode to Multipart (auto-wraps text + HTML) or paste raw MIME boundary sections.",
                penalty=12,
            )

    # Check Subject spam cues (read from Header Format Subject: line first, fallback to Subject input)
    hdr_subj_val = " ".join(header_values.get("subject", [])).strip()
    eff_subject = hdr_subj_val.replace("[subject]", subject).strip() if hdr_subj_val else subject
    if not eff_subject:
        _add("warn", "empty_subject", "Subject is empty", "Empty subjects increase spam scoring.", penalty=10)
    else:
        letters = [c for c in eff_subject if c.isalpha()]
        if len(letters) >= 8 and sum(1 for c in letters if c.isupper()) / len(letters) > 0.75:
            _add("warn", "caps_subject", "Subject is mostly UPPERCASE", "Excessive capitalization triggers spam filters.", penalty=8)
        if "!!!" in eff_subject or "$$$" in eff_subject:
            _add("warn", "punct_subject", "Excessive punctuation in Subject", "Avoid '!!!' or '$$$' in subject lines.", penalty=6)
        low_sub = eff_subject.lower()
        hit_words = [w for w in _SPAM_SUBJECT_WORDS if w in low_sub]
        if hit_words:
            _add("warn", "spam_words_subject", f"Spammy phrase in Subject: '{hit_words[0]}'", "Consider using natural, transactional phrasing.", penalty=8)

    grade = "A" if score >= 90 else ("B" if score >= 75 else ("C" if score >= 60 else "D"))
    return {
        "score": score,
        "grade": grade,
        "issues": issues,
        "error_count": sum(1 for i in issues if i["severity"] == "error"),
        "warn_count": sum(1 for i in issues if i["severity"] == "warn"),
        "header_names": sorted(header_counts.keys()),
    }


def render_header_preview(
    cfg: dict[str, Any],
    *,
    sample_target: dict[str, Any] | None = None,
    destination_email: str = "seed@gmail.com",
    test_mode: str = "pmta",
) -> dict[str, Any]:
    """Render the exact RFC822 message PMTA Pulse will inject using build_test_message()."""
    from app.test_engine import build_test_message

    tgt = dict(sample_target or {})
    mode = str(test_mode or "pmta").lower()
    is_office = mode == "office"
    item = {
        "test_uid": "PT-PREVIEW-0001",
        "run_id": 999,
        "server_name": tgt.get("server_name") or "vsys01",
        "vmta_name": tgt.get("vmta_name") or ("o365-preview-vmta" if is_office else "default-ip-1"),
        "vmta_type": "office" if is_office else str(tgt.get("vmta_type") or "default"),
        "sending_ip": tgt.get("sending_ip") or tgt.get("ip") or "203.0.113.10",
        "rdns": tgt.get("rdns") or "mail.example.com",
        "sending_domain": tgt.get("sending_domain") or tgt.get("domain") or "example.com",
        "smtp_user": tgt.get("smtp_user") or ("sender@example.com" if is_office else ""),
        "destination_email": destination_email or "seed@gmail.com",
        "pmta_job_id": "pt_preview_job",
        "pmta_env_id": "env_preview_0001",
    }
    mail_from, helo, message_id, raw_msg = build_test_message(item, cfg)
    if "\n\n" in raw_msg:
        raw_headers, raw_body = raw_msg.split("\n\n", 1)
    else:
        raw_headers, raw_body = raw_msg, ""

    lint = lint_header_config(cfg, test_mode=mode)
    return {
        "mail_from": mail_from,
        "rcpt_to": item["destination_email"],
        "helo": helo,
        "message_id": message_id or "(Generated natively by Exchange Online / remote relay)",
        "raw_headers": raw_headers,
        "raw_body": raw_body[:3000],
        "sample_target": {
            "server_name": item["server_name"],
            "vmta_name": item["vmta_name"],
            "sending_ip": item["sending_ip"],
            "sending_domain": item["sending_domain"],
        },
        "lint": lint,
    }


def analyze_received_headers(
    raw_headers: str,
    evidence: dict[str, Any] | None = None,
    item: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Deep deliverability analysis of a message's actual landed RFC822 headers (Inbox or Spam)."""
    import email as _email

    ev = dict(evidence or {})
    it = dict(item or {})
    raw = str(raw_headers or ev.get("raw_headers") or "").strip()
    msg = _email.message_from_string(raw) if raw else _email.message.Message()

    from_hdr = str(msg.get("From") or ev.get("from") or "").strip()
    rp_hdr = str(msg.get("Return-Path") or ev.get("return_path") or "").strip()
    reply_hdr = str(msg.get("Reply-To") or ev.get("reply_to") or "").strip()
    subj_hdr = str(msg.get("Subject") or ev.get("subject") or it.get("sent_subject") or "").strip()
    msgid_hdr = str(msg.get("Message-ID") or ev.get("message_id") or it.get("message_id") or "").strip()
    xmailer_hdr = str(msg.get("X-Mailer") or ev.get("x_mailer") or "").strip()
    ct_hdr = str(msg.get("Content-Type") or "").strip()
    list_unsub = str(msg.get("List-Unsubscribe") or "").strip()
    dkim_sigs = msg.get_all("DKIM-Signature") or []
    received_all = msg.get_all("Received") or ev.get("received_hops") or []

    from_dom = _extract_domain(from_hdr) or str(it.get("sending_domain") or "").strip().lower()
    rp_dom = _extract_domain(rp_hdr)
    reply_dom = _extract_domain(reply_hdr)
    msgid_dom = _extract_domain(msgid_hdr)

    # Parse Forefront key:value tags (CIP, PTR, SCL, SFV, CAT, H, CTRY, IPV)
    ff_text = str(ev.get("forefront_report") or "") or "\n".join(str(x) for x in (msg.get_all("X-Forefront-Antispam-Report") or []))
    ff_kv: dict[str, str] = {}
    for pair in re.findall(r"([A-Za-z0-9_-]+)\s*:\s*([^;\r\n]+)", ff_text):
        ff_kv[pair[0].strip().upper()] = pair[1].strip()

    scl = ev.get("scl")
    if scl is None and "SCL" in ff_kv:
        try:
            scl = int(ff_kv["SCL"])
        except ValueError:
            scl = None
    if scl is None:
        org_scl = str(msg.get("X-MS-Exchange-Organization-SCL") or "").strip()
        if re.match(r"^-?\d+$", org_scl):
            scl = int(org_scl)

    bcl = ev.get("bcl")
    if bcl is None:
        ms_anti = str(ev.get("microsoft_antispam") or "") or "\n".join(str(x) for x in (msg.get_all("X-Microsoft-Antispam") or []))
        mb = re.search(r"\bBCL\s*:\s*(-?\d+)\b", ms_anti, re.I)
        if mb:
            try:
                bcl = int(mb.group(1))
            except ValueError:
                pass

    sfv = str(ev.get("sfv") or ff_kv.get("SFV") or "").upper()
    cat = str(ev.get("cat") or ff_kv.get("CAT") or "").upper()
    ff_dir = str(ff_kv.get("DIR") or "").upper()
    spam_score = str(ev.get("spam_score") or "")
    spam_engine = str(ev.get("spam_engine") or "")

    # Parse Vade Secure / RazorGate-Vade / Legacy Vade Retro signals (stored OR fallback from raw headers)
    from app.mailbox_verifier import classify_vade_level, parse_vade_headers

    vade_parsed = parse_vade_headers(msg, raw)
    vade_score = ev.get("vade_score") if ev.get("vade_score") is not None else vade_parsed.get("vade_score")
    vade_verdict = str(ev.get("vade_verdict") or vade_parsed.get("vade_verdict") or "").strip()
    vade_status = str(ev.get("vade_status") or vade_parsed.get("vade_status") or "").strip()
    vade_malware = str(ev.get("vade_malware") or vade_parsed.get("vade_malware") or "").strip()
    vade_dom = str(ev.get("vade_dom") or vade_parsed.get("vade_dom") or "").strip()
    vade_engine = str(ev.get("vade_engine") or vade_parsed.get("vade_engine") or "").strip()
    vade_level = str(ev.get("vade_level") or "").strip() or classify_vade_level(
        int(vade_score) if vade_score is not None and str(vade_score) != "" else None,
        vade_verdict,
        vade_status,
        vade_malware,
    )
    has_vade = bool(vade_engine or vade_score is not None or vade_verdict or vade_status or vade_malware)

    spf = str(ev.get("spf") or "none").lower()
    dkim = str(ev.get("dkim") or "none").lower()
    dkim_dom = str(ev.get("dkim_domain") or "").lower()
    dmarc = str(ev.get("dmarc") or "none").lower()
    arc = str(ev.get("arc") or "none").lower()

    if not dkim_dom and dkim_sigs:
        md = re.search(r"\bd\s*=\s*([a-z0-9._-]+)", str(dkim_sigs[0]), re.I)
        if md:
            dkim_dom = md.group(1).lower()

    def _aligned(d1: str, d2: str) -> bool:
        if not d1 or not d2:
            return False
        return d1 == d2 or d1.endswith("." + d2) or d2.endswith("." + d1)

    dkim_aligned = _aligned(dkim_dom, from_dom) if dkim_dom and from_dom else False
    spf_aligned = _aligned(rp_dom, from_dom) if rp_dom and from_dom else False

    findings: list[dict[str, Any]] = []
    score = 100

    def _add_f(level: str, area: str, title: str, detail: str, fix: str = "", penalty: int = 0) -> None:
        nonlocal score
        score = max(0, score - penalty)
        findings.append({
            "level": level,  # 'critical' | 'warn' | 'good' | 'info'
            "area": area,
            "title": title,
            "detail": detail,
            "fix": fix,
        })

    # 1. Placement & SCL / BCL / SFV analysis
    status = str(it.get("status") or "").lower()
    folder = str(it.get("mailbox_folder") or ev.get("folder") or "")
    if status == "delivered_spam" or "spam" in folder.lower() or "junk" in folder.lower():
        _add_f("critical", "Placement", f"Landed in Spam / Junk ({folder or 'Spam'})",
               "The receiving ISP classified this message as spam.",
               "Review the Critical/Warning items below (SCL, DKIM alignment, From/Subject randomness, or domain reputation).", penalty=25)
    elif status == "delivered_inbox":
        tab = str(ev.get("gmail_tab") or "")
        if tab and tab != "Primary":
            _add_f("warn", "Placement", f"Landed in Inbox → {tab} tab",
                   "Message reached Inbox, but Gmail routed it into a secondary tab.",
                   "Reduce promotional markup/links and test plain-text conversational templates to move to Primary.", penalty=5)
        else:
            _add_f("good", "Placement", f"Landed in Inbox ({folder or 'INBOX'})", "Message passed ISP spam filtering cleanly.")

    if scl is not None:
        out_note = " (Note: DIR=OUT outbound Microsoft stamp; check receiving ISP verdict below.)" if (ff_dir == "OUT" and has_vade) else ""
        if scl <= 1:
            _add_f("good", "Microsoft SCL", f"SCL: {scl} (Clean / Not Spam)",
                   f"Microsoft EOP assigned SCL {scl} (SFV={sfv or 'N/A'}, BCL={bcl if bcl is not None else 'N/A'}).{out_note}")
        elif scl in (5, 6):
            _add_f("critical", "Microsoft SCL", f"SCL: {scl} (Marked as Spam by Microsoft EOP)",
                   f"SCL {scl} puts mail in Junk (SFV={sfv or 'SPM'}, CAT={cat or 'SPM'}). Usually triggered by weak domain reputation, random From/Subject patterns, or unaligned DKIM.",
                   "Enable custom-domain DKIM in M365 Defender, warm up the domain gradually, and test natural human From Name + Subject instead of random strings.", penalty=25)
        elif scl >= 9:
            _add_f("critical", "Microsoft SCL", f"SCL: {scl} (High-Confidence Spam)",
                   f"SCL {scl} indicates strong spam confidence (SFV={sfv or 'SPM'}, CAT={cat or 'HSPM'}). Common causes: flagged domain/tenant, blacklisted relay IP, or failed auth.",
                   "Rotate/rest this domain or tenant, verify DNSBL/rDNS health, check custom DKIM signing, and test with a fresh clean plain-text message.", penalty=35)
        else:
            _add_f("warn", "Microsoft SCL", f"SCL: {scl} (Borderline)",
                   f"Elevated SCL {scl} (SFV={sfv or 'N/A'}).", "Tighten auth alignment and content hygiene.", penalty=10)
    elif spam_score and not has_vade:
        _add_f("info", "ISP Spam Filter", f"{spam_engine or 'ISP'} Score: {spam_score}",
               "Non-Exchange ISP spam score extracted from received headers.")

    # 1b. Vade Secure / RazorGate-Vade / Vade Retro findings
    if has_vade:
        v_parts = []
        if vade_score is not None:
            v_parts.append(f"Score: {vade_score}")
        if vade_verdict:
            v_parts.append(f"Verdict: {vade_verdict}")
        if vade_status:
            v_parts.append(f"Status: {vade_status}")
        if vade_malware:
            v_parts.append(f"Malware: {vade_malware}")
        v_summary = " · ".join(v_parts) or "Detected"
        v_lbl = vade_engine or "VadeSecure"
        if vade_level == "clean":
            _add_f(
                "good",
                v_lbl,
                f"{v_lbl}: Clean ({v_summary})",
                f"Passed {v_lbl} filtering cleanly (score < 100 and clean verdict/status → Inbox eligible).",
            )
        elif vade_level == "warn":
            _add_f(
                "warn",
                v_lbl,
                f"{v_lbl}: Borderline / Bulk ({v_summary})",
                f"{v_lbl} classified this message as commercial, graymail, suspect, or borderline (score 100–199).",
                "Tighten SPF/DKIM/DMARC alignment, simplify promotional HTML, and check redirect/tracking domain reputation.",
                penalty=12,
            )
        elif vade_level == "spam":
            _add_f(
                "critical",
                v_lbl,
                f"{v_lbl}: Spam ({v_summary})",
                f"{v_lbl} flagged this message as Spam (score ≥ 200 or spam verdict → routed to Spam/Junk).",
                "Verify aligned SPF/DKIM/DMARC on the From domain, remove hidden HTML obfuscation or random-string subjects, and isolate redirect domain vs body.",
                penalty=25,
            )
        else:
            _add_f(
                "critical",
                v_lbl,
                f"{v_lbl}: High-Risk Spam / Threat ({v_summary})",
                f"{v_lbl} assigned a high-severity verdict (Phishing / Malware / spam:medium-high / score ≥ 350).",
                "Check for phishing/urgency wording, domain mismatches, malware triggers, and unaligned authentication before re-testing.",
                penalty=35,
            )

        if vade_malware and vade_malware.strip().lower() not in ("clean", "none", "ok"):
            _add_f(
                "critical",
                "Vade Malware",
                f"X-VadeSecure-Malware: {vade_malware}",
                "Vade Secure flagged malware or malicious payload/URL in this message.",
                "Inspect all links, attachments, and scripts immediately.",
                penalty=40,
            )

    if bcl is not None:
        if bcl >= 6:
            _add_f("critical", "Bulk Score (BCL)", f"BCL: {bcl}/9 (High Bulk Complaint Level)",
                   "Microsoft flags the sending IP/infrastructure as high-volume bulk mail.",
                   "Lower sending velocity, warm up cleanly, and avoid shared noisy relay IPs.", penalty=15)
        elif bcl >= 4:
            _add_f("warn", "Bulk Score (BCL)", f"BCL: {bcl}/9 (Moderate Bulk)",
                   "Moderate bulk classification; aggressive recipients may route to Junk.",
                   "Keep engagement high and warm up gradually.", penalty=6)
        else:
            _add_f("good", "Bulk Score (BCL)", f"BCL: {bcl}/9 (Low / Clean)", "Not flagged as bulk sender.")

    # 2. SPF / DKIM / DMARC / ARC & Alignment
    if spf == "pass":
        if rp_dom and from_dom and not spf_aligned:
            _add_f("warn", "SPF Alignment", f"SPF passes, but Return-Path ({rp_dom}) ≠ From ({from_dom})",
                   "SPF passed for the envelope domain, but DMARC SPF alignment fails because Return-Path doesn't match From.",
                   "Align Return-Path / Bounce domain with your From domain.", penalty=10)
        else:
            _add_f("good", "SPF", "SPF Pass & Aligned", f"SPF passed for {rp_dom or from_dom or 'sender'}.")
    elif spf in ("fail", "softfail", "permerror"):
        _add_f("critical", "SPF", f"SPF {spf.upper()}",
               f"Receiving server rejected/penalized SPF ({ev.get('received_spf') or 'check SPF record'}).",
               f"Ensure {from_dom or 'your domain'} SPF includes your sending IP or include:spf.protection.outlook.com (max 10 lookups).", penalty=25)
    else:
        _add_f("warn", "SPF", f"SPF: {spf}", "No SPF pass recorded in Authentication-Results.", "Verify your TXT SPF record is published.", penalty=8)

    if dkim == "pass":
        if dkim_dom and from_dom and not dkim_aligned:
            extra_o365 = " (Office 365 is signing with its default .onmicrosoft.com key!)" if "onmicrosoft.com" in dkim_dom else ""
            _add_f("critical", "DKIM Alignment", f"DKIM passes, but MISALIGNED (d={dkim_dom} vs From={from_dom})",
                   f"Message is signed by {dkim_dom} instead of {from_dom}{extra_o365}. This breaks DMARC DKIM alignment and raises SCL!",
                   f"Publish selector1 & selector2 CNAME records for {from_dom} and enable DKIM signing in Microsoft 365 Defender (or configure PMTA DKIM for {from_dom}).", penalty=20)
        else:
            _add_f("good", "DKIM", f"DKIM Pass & Aligned (d={dkim_dom or from_dom})", "Valid aligned DKIM signature verified by receiver.")
    elif dkim == "fail":
        _add_f("critical", "DKIM", "DKIM FAIL (Signature Invalid / Modified in Transit)",
               "DKIM signature failed cryptographic verification.",
               "Check your DNS DKIM public key matches the private key and ensure no relay rewrites body/headers after signing.", penalty=25)
    else:
        _add_f("critical", "DKIM", "No DKIM Signature Found",
               "Message arrived unsigned (dkim=none). Gmail, Yahoo, Telia, and Microsoft heavily penalize unsigned mail.",
               f"Enable DKIM signing for {from_dom or 'your sending domain'} (selector1/selector2 for M365 or domain-key in PMTA).", penalty=20)

    if dmarc == "pass" or dmarc == "bestguesspass":
        _add_f("good", "DMARC", f"DMARC {dmarc.upper()}", "DMARC policy passed.")
    elif dmarc == "fail":
        _add_f("critical", "DMARC", "DMARC FAIL",
               "Neither SPF nor DKIM passed in alignment with the From domain.",
               "Fix DKIM alignment (d=From domain) and SPF alignment, and verify _dmarc TXT record.", penalty=20)
    else:
        _add_f("warn", "DMARC", "DMARC: none (No Policy Published)",
               "No DMARC record detected by receiving server.",
               f"Publish a TXT record at _dmarc.{from_dom or 'yourdomain.com'}: v=DMARC1; p=none; adkim=r; aspf=r", penalty=8)

    # 3. Header Hygiene & Routing Checks
    if xmailer_hdr:
        low_xm = xmailer_hdr.lower()
        if any(sig in low_xm for sig in _RISKY_XMAILERS):
            _add_f("warn", "Header Hygiene", f"Spam-fingerprinted X-Mailer: {xmailer_hdr}",
                   "This X-Mailer signature is associated with bulk scripts.", "Strip the X-Mailer header completely.", penalty=10)
        else:
            _add_f("info", "Header Hygiene", f"X-Mailer present: {xmailer_hdr}", "Consider omitting X-Mailer for cleaner headers.")

    if msgid_hdr:
        if "prod.outlook.com" in msgid_dom or "namprd" in msgid_dom or "eurprd" in msgid_dom:
            _add_f("good", "Message-ID", "Native Exchange Online Message-ID", f"Authentic M365 Message-ID ({msgid_hdr[:80]}).")
        elif from_dom and msgid_dom and not _aligned(msgid_dom, from_dom):
            _add_f("warn", "Message-ID", f"Message-ID domain ({msgid_dom}) ≠ From ({from_dom})",
                   "Mismatched Message-ID domain can look spoofed on strict filters.",
                   "Use <[ua_12]@[domain]> for PMTA or omit Message-ID for Office 365 so Exchange generates its native ID.", penalty=6)

    if reply_dom and from_dom and not _aligned(reply_dom, from_dom):
        _add_f("warn", "Reply-To", f"Reply-To domain ({reply_dom}) ≠ From ({from_dom})",
               "Cross-domain Reply-To increases phishing/spam suspicion.", "Match Reply-To domain to From domain or omit Reply-To.", penalty=6)

    # Detect random-looking From Name / Subject (very common cause of SCL 5 on Office tests!)
    fn_only = from_hdr.split("<")[0].strip().strip('"')
    if fn_only and len(fn_only) >= 8 and " " not in fn_only and not any(v in fn_only.lower() for v in ("aeiou")):
        _add_f("warn", "Sender Identity", f"Random-looking From Name ('{fn_only}')",
               "Gibberish single-word From Names (e.g. [al_9_19]) trigger heuristic spam scoring at EOP and ISPs.",
               "Use a realistic human or brand From Name (e.g. 'Sarah Miller' or 'Billing Desk').", penalty=8)
    if subj_hdr and len(subj_hdr) >= 6 and re.match(r"^[a-z]{5,12}(\s+\[|$)", subj_hdr):
        _add_f("warn", "Subject Line", f"Random-looking Subject ('{subj_hdr[:50]}')",
               "Random lowercase strings like [a_5_10] look like automated probes to ISP content filters.",
               "Test with a realistic short subject (e.g. 'Quick question about Tuesday') to measure true inbox placement.", penalty=6)

    # Parse Received hops
    hops_parsed: list[dict[str, str]] = []
    unencrypted_hops = 0
    for idx, h in enumerate(received_all[:10], start=1):
        hs = re.sub(r"\s+", " ", str(h)).strip()
        m_from = re.search(r"\bfrom\s+([^\s(]+)", hs, re.I)
        m_by = re.search(r"\bby\s+([^\s(]+)", hs, re.I)
        m_with = re.search(r"\bwith\s+([A-Za-z0-9_-]+)", hs, re.I)
        m_ip = re.search(r"\[([0-9a-fA-F:.]+)\]", hs)
        proto = m_with.group(1) if m_with else ""
        tls = "TLS" in proto.upper() or "ESMTPS" in proto.upper() or "SMTPS" in proto.upper() or "HTTPS" in proto.upper()
        if proto and not tls and idx <= 2:
            unencrypted_hops += 1
        hops_parsed.append({
            "hop": str(idx),
            "from": m_from.group(1) if m_from else "",
            "by": m_by.group(1) if m_by else "",
            "ip": m_ip.group(1) if m_ip else "",
            "protocol": proto or "SMTP",
            "tls": "Yes" if tls else "No/Local",
            "raw": hs[:260],
        })

    if unencrypted_hops:
        _add_f("warn", "Transport TLS", "External hop without TLS detected",
               "One of the top Received hops did not advertise ESMTPS/TLS.",
               "Ensure PowerMTA uses `use-starttls yes` for outbound routes.", penalty=6)

    grade = "A" if score >= 90 else ("B" if score >= 75 else ("C" if score >= 60 else ("D" if score >= 45 else "F")))
    order_rank = {"critical": 0, "warn": 1, "info": 2, "good": 3}
    findings.sort(key=lambda x: order_rank.get(x["level"], 9))

    return {
        "score": score,
        "grade": grade,
        "placement": {
            "status": status,
            "folder": folder,
            "gmail_tab": ev.get("gmail_tab") or "",
            "matched_by": ev.get("matched_by") or "",
        },
        "spam_signals": {
            "scl": scl,
            "bcl": bcl,
            "sfv": sfv,
            "cat": cat,
            "ff_dir": ff_dir,
            "spam_score": spam_score,
            "spam_engine": spam_engine,
            "vade_score": vade_score,
            "vade_verdict": vade_verdict,
            "vade_status": vade_status,
            "vade_malware": vade_malware,
            "vade_dom": vade_dom,
            "vade_engine": vade_engine,
            "vade_level": vade_level,
            "connecting_ip": ff_kv.get("CIP", ""),
            "ptr": ff_kv.get("PTR", ""),
            "helo": ff_kv.get("H", ""),
            "country": ff_kv.get("CTRY", ""),
        },
        "auth": {
            "spf": spf,
            "spf_aligned": spf_aligned,
            "dkim": dkim,
            "dkim_domain": dkim_dom,
            "dkim_aligned": dkim_aligned,
            "dmarc": dmarc,
            "arc": arc,
        },
        "identities": {
            "from": from_hdr,
            "from_domain": from_dom,
            "return_path": rp_hdr,
            "return_path_domain": rp_dom,
            "reply_to": reply_hdr,
            "message_id": msgid_hdr,
            "subject": subj_hdr,
            "x_mailer": xmailer_hdr,
            "content_type": ct_hdr,
            "has_list_unsubscribe": bool(list_unsub),
        },
        "hops": hops_parsed,
        "findings": findings,
        "critical_count": sum(1 for f in findings if f["level"] == "critical"),
        "warn_count": sum(1 for f in findings if f["level"] == "warn"),
        "raw_headers": raw[:18000],
    }

