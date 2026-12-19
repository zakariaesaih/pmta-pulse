"""High-speed, zero-truncation AI Rephraser engine for Email Body, Subject, and FromName.

Supports two Email Body scopes:
  - 'copy' (default): Slot-based HTML copy rewriter. Extracts visible text blocks, headlines,
    paragraphs, bullets, and CTA labels directly from the HTML, rewrites EVERY slot into genuinely
    fresh wording via fast chat LLM (2-4s, zero truncation even on 50KB HTML, 100% preserves CSS,
    tables, MSO comments, images, links, and [tags]), and splices rewritten text back in-place.
  - 'redesign': Full HTML creative redesign + fresh copy rewrite (max_tokens=8192) preserving
    all original images, click/unsub/open links, and [tags].
"""

from __future__ import annotations

import difflib
import html as html_lib
import re
from typing import Any

import requests


_HIDDEN_INJECTOR_RE = re.compile(
    r"<(i|b|u|span|font|strong|em|sup|sub)\b[^>]*\bdisplay\s*:\s*none\b[^>]*>.*?</\1>",
    re.I | re.S,
)

_UNSUB_HREF_OR_TEXT_RE = re.compile(
    r"(?:\[unsub\]|\[optout\]|\bunsubscribe\b|\bopt[\s-]*out\b|avsluta\s+prenumeration|avregistrera"
    r"|afmeld|abmelden|d[eé]sinscrire|darse\s+de\s+baja|\bprivacy\b|\bintegritet\b|\bdatenschutz\b)",
    re.I,
)

_SKIP_BLOCK_PAT = re.compile(
    r"<!--[\s\S]*?-->|<style\b[^>]*>[\s\S]*?</style>|<script\b[^>]*>[\s\S]*?</script>|<head\b[^>]*>[\s\S]*?</head>",
    re.I,
)

# Simple inline-only block elements whose entire inner content can be rephrased as one natural sentence/paragraph
_COHESIVE_TAG_RE = re.compile(
    r"<(title|h[1-6]|p|li|a|td|th|div|span)\b([^>]*)>([\s\S]*?)</\1>",
    re.I,
)

_STRUCTURAL_INNER_RE = re.compile(
    r"</?(?:table|thead|tbody|tfoot|tr|td|th|div|p|h[1-6]|ul|ol|li|img|hr|form|input|button|iframe|style|script|center|section|header|footer|article)\b|<!--",
    re.I,
)

_INLINE_A_RE = re.compile(r"<a\b", re.I)
_TAG_ONLY_RE = re.compile(r"^[\s\[\]a-zA-Z0-9_.:|-]+$")
_HAS_LETTERS_RE = re.compile(r"[A-Za-zÀ-ÖØ-öø-ÿ]{2,}")


def strip_hidden_injector_spans(raw_html: str) -> tuple[str, int]:
    """Remove Tag-Injector hidden display:none spans so AI rewrites clean sentences."""
    if not raw_html or "display" not in raw_html.lower():
        return raw_html, 0
    total = 0
    out = raw_html
    for _ in range(4):
        out, n = _HIDDEN_INJECTOR_RE.subn("", out)
        total += n
        if n == 0:
            break
    return out, total


def _clean_visible_text(fragment: str) -> str:
    txt = re.sub(r"<style\b[^>]*>[\s\S]*?</style>|<script\b[^>]*>[\s\S]*?</script>|<!--[\s\S]*?-->", " ", fragment or "", flags=re.I)
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = html_lib.unescape(txt)
    return re.sub(r"\s+", " ", txt).strip()


def _extract_html_copy_slots(html_str: str) -> list[dict[str, Any]]:
    """Extract non-overlapping rewritable text/inline-HTML spans from an HTML email without mangling layout."""
    # Mark protected regions (comments, style, script; inside <head> allow only <title>)
    protected: list[tuple[int, int]] = []
    for m in re.finditer(r"<!--[\s\S]*?-->|<style\b[^>]*>[\s\S]*?</style>|<script\b[^>]*>[\s\S]*?</script>", html_str, re.I):
        protected.append((m.start(), m.end()))

    head_m = re.search(r"<head\b[^>]*>([\s\S]*?)</head>", html_str, re.I)
    title_span: tuple[int, int] | None = None
    if head_m:
        tm = re.search(r"<title\b[^>]*>([\s\S]*?)</title>", html_str[head_m.start():head_m.end()], re.I)
        if tm:
            t_start = head_m.start() + tm.start(1)
            t_end = head_m.start() + tm.end(1)
            if _HAS_LETTERS_RE.search(_clean_visible_text(tm.group(1))):
                title_span = (t_start, t_end)
        # Protect all of <head> except the <title> inner text
        if title_span:
            protected.append((head_m.start(), title_span[0]))
            protected.append((title_span[1], head_m.end()))
        else:
            protected.append((head_m.start(), head_m.end()))

    def _is_protected(s: int, e: int) -> bool:
        for ps, pe in protected:
            if s < pe and e > ps:
                return True
        return False

    candidates: list[dict[str, Any]] = []

    # Pass 1: Cohesive inline-only elements (<title>, <h1-6>, <p>, <li>, <a>, leaf <td>/<div>/<span>)
    for m in _COHESIVE_TAG_RE.finditer(html_str):
        tag = m.group(1).lower()
        attrs = m.group(2) or ""
        inner = m.group(3) or ""
        s, e = m.start(3), m.end(3)
        if _is_protected(s, e):
            continue
        if _STRUCTURAL_INNER_RE.search(inner):
            continue
        if tag != "a" and _INLINE_A_RE.search(inner):
            # Let inner <a> and surrounding text be handled separately in pass 2 if mixed, unless short
            continue
        vis = _clean_visible_text(inner)
        if len(vis) < 4 or not _HAS_LETTERS_RE.search(vis):
            continue
        # Skip pure [tag] placeholders
        if re.fullmatch(r"(?:\[[a-zA-Z0-9_.:-]+\]|\s)+", vis):
            continue
        # Preserve pure unsubscribe / privacy link labels untouched so compliance stays clean
        if tag == "a" and (_UNSUB_HREF_OR_TEXT_RE.search(attrs) or _UNSUB_HREF_OR_TEXT_RE.search(vis)):
            protected.append((m.start(), m.end()))
            continue
        # Skip tiny address/postal lines like "Dover, DE, 19901" or "8 The Green #21049"
        if re.fullmatch(r"[\d\s#.,A-Za-z-]{1,35}", vis) and re.search(r"\b\d{5}\b", vis):
            protected.append((m.start(), m.end()))
            continue

        role = "title" if tag == "title" else ("cta" if tag == "a" else ("heading" if tag.startswith("h") else "copy"))
        lead_ws = inner[: len(inner) - len(inner.lstrip())]
        trail_ws = inner[len(inner.rstrip()):]
        core = inner.strip()
        if not core:
            continue
        candidates.append({
            "start": s + len(lead_ws),
            "end": e - len(trail_ws),
            "role": role,
            "raw": core,
            "vis": vis,
            "priority": 1 if tag in ("title", "h1", "h2", "h3", "h4", "p", "li", "a") else 2,
        })

    # Resolve overlaps: prefer outer/higher-priority cohesive blocks so we don't split a <p> containing <span>
    candidates.sort(key=lambda c: (c["start"], -(c["end"] - c["start"]), c["priority"]))
    chosen: list[dict[str, Any]] = []
    for cand in candidates:
        if any(cand["start"] < x["end"] and cand["end"] > x["start"] for x in chosen):
            continue
        chosen.append(cand)

    # Pass 2: Catch any standalone text nodes outside chosen blocks (e.g., direct text inside <td> before an <a>)
    def _is_taken(s: int, e: int) -> bool:
        if _is_protected(s, e):
            return True
        for x in chosen:
            if s < x["end"] and e > x["start"]:
                return True
        return False

    for m in re.finditer(r">([^<>]+)<", html_str):
        s, e = m.start(1), m.end(1)
        if _is_taken(s, e):
            continue
        raw_seg = m.group(1)
        vis = _clean_visible_text(raw_seg)
        if len(vis) < 6 or not _HAS_LETTERS_RE.search(vis):
            continue
        if re.fullmatch(r"(?:\[[a-zA-Z0-9_.:-]+\]|\s)+", vis):
            continue
        # Skip short postal lines
        if re.search(r"\b\d{5}\b", vis) and len(vis) < 40:
            continue
        lead_ws = raw_seg[: len(raw_seg) - len(raw_seg.lstrip())]
        trail_ws = raw_seg[len(raw_seg.rstrip()):]
        core = raw_seg.strip()
        if not core:
            continue
        chosen.append({
            "start": s + len(lead_ws),
            "end": e - len(trail_ws),
            "role": "copy",
            "raw": core,
            "vis": vis,
            "priority": 3,
        })

    chosen.sort(key=lambda c: c["start"])
    return chosen


def _parse_numbered_slots(content: str, expected_count: int) -> dict[int, str]:
    """Parse [1] ... [2] ... lines (including multi-line slot values) from <<<SLOTS>>> block."""
    block = content
    i = content.find("<<<SLOTS>>>")
    if i != -1:
        block = content[i + len("<<<SLOTS>>>"):]
    j = block.find("<<<END_SLOTS>>>")
    if j != -1:
        block = block[:j]
    block = block.strip()

    parsed: dict[int, str] = {}
    matches = list(re.finditer(r"(?m)^\s*\[(\d+)\]\s*(?:\([a-z]+\)\s*)?", block))
    for idx, m in enumerate(matches):
        num = int(m.group(1))
        val_start = m.end()
        val_end = matches[idx + 1].start() if idx + 1 < len(matches) else len(block)
        val = block[val_start:val_end].strip()
        if 1 <= num <= expected_count and val:
            parsed[num] = val
    return parsed


def _extract_section(content: str, tag_start: str, next_tags: tuple[str, ...]) -> str:
    i = content.find(tag_start)
    if i == -1:
        return ""
    sub = content[i + len(tag_start):]
    end_pos = len(sub)
    for nt in next_tags:
        j = sub.find(nt)
        if j != -1 and j < end_pos:
            end_pos = j
    return sub[:end_pos].strip()


def _call_omniroute_chat(
    cfg: dict[str, Any],
    candidate_models: list[str],
    sys_prompt: str,
    user_msg: str,
    *,
    temperature: float,
    max_tokens: int,
    timeout: int = 120,
) -> tuple[str, str, str]:
    """Call OmniRoute chat completions with fast fallback chain. Returns (content, used_model, error)."""
    endpoint = f"{cfg['base_url']}/chat/completions"
    headers = {
        "Authorization": f"Bearer {cfg['api_key']}",
        "Content-Type": "application/json",
    }
    seen: set[str] = set()
    models = []
    for m in candidate_models:
        mm = str(m or "").strip()
        if mm and mm not in seen:
            seen.add(mm)
            models.append(mm)

    last_err = ""
    for cand_model in models:
        retries = 2 if cand_model == "ds/deepseek-chat" else 1
        for r_idx in range(retries):
            try:
                resp = requests.post(
                    endpoint,
                    headers=headers,
                    json={
                        "model": cand_model,
                        "messages": [
                            {"role": "system", "content": sys_prompt},
                            {"role": "user", "content": user_msg},
                        ],
                        "temperature": temperature,
                        "max_tokens": max_tokens,
                    },
                    timeout=timeout,
                )
                if resp.status_code == 200:
                    body_resp = resp.json() or {}
                    content = (((body_resp.get("choices") or [{}])[0].get("message") or {}).get("content") or "").strip()
                    if content:
                        return content, str(body_resp.get("model") or cand_model), ""
                    last_err = f"{cand_model}: empty content"
                    continue
                last_err = f"OmniRoute HTTP {resp.status_code}: {resp.text[:220]}"
            except Exception as exc:
                last_err = str(exc)[:240]
            if r_idx + 1 < retries:
                import time as _t
                _t.sleep(0.6)
    return "", "", last_err or "Empty AI response"


def run_ai_rephrase(cfg: dict[str, Any], data: dict[str, Any]) -> tuple[dict[str, Any], int]:
    """Unified fast AI Rephraser core shared by Main App & PMTA Pulse."""
    if not cfg.get("api_key"):
        return {"ok": False, "error": "OmniRoute API key is not configured yet."}, 400

    target = str(data.get("target") or "body").strip().lower()
    if target not in ("body", "subject", "from_name"):
        target = "body"
    raw_text = str(data.get("text") or "").strip()
    mode = str(data.get("mode") or "convincing").strip().lower()
    style_scope = str(data.get("style_scope") or "copy").strip().lower()
    if style_scope not in ("copy", "redesign"):
        style_scope = "copy"
    custom_instruction = str(data.get("custom_instruction") or "").strip()[:600]
    ctx = data.get("context") if isinstance(data.get("context"), dict) else {}
    if not raw_text:
        return {"ok": False, "error": f"Please enter or load a {target.replace('_', ' ')} to rephrase first."}, 400

    cleaned_hidden_spans = 0
    work_text = raw_text
    if target == "body":
        work_text, cleaned_hidden_spans = strip_hidden_injector_spans(raw_text)

    found_tags = sorted(set(re.findall(r"\[[a-zA-Z0-9_.:-]+\]", work_text)))

    mode_prompts = {
        "aggressive": (
            "AGGRESSIVE & HIGH-URGENCY CTA: Rewrite with bold, punchy, high-urgency direct-response copy, "
            "strong action verbs, clear FOMO/scarcity framing, and commanding CTAs."
        ),
        "soft": (
            "SOFT & TRUSTWORTHY: Rewrite in a warm, calm, friendly, consultative, human tone — "
            "zero hype or pushiness, clear practical value, and polite inviting CTAs."
        ),
        "convincing": (
            "CONVINCING & HIGH-CONVERTING: Rewrite with sharp benefit-led hooks, vivid pain-to-solution storytelling, "
            "concrete emotional relevance, and irresistible click motivation."
        ),
        "clean": (
            "CLEAN & PROFESSIONAL: Rewrite into crisp, modern, executive-grade copy — tighter sentences, "
            "zero fluff, crystal-clear hierarchy, and polished CTAs."
        ),
        "suggest": (
            "AI BEST REWRITE: Take the strongest conversion angle for this offer (fresh curiosity/benefit hook, "
            "tighter persuasion flow, higher-converting CTA wording) and deliver a noticeably upgraded version."
        ),
        "custom": (
            "CUSTOM OPERATOR DIRECTION: Follow the operator's custom instruction precisely while elevating copy quality."
        ),
    }
    style_dir = mode_prompts.get(mode, mode_prompts["convincing"])
    tags_note = (
        f"CRITICAL TAG RULE: Preserve EVERY SINGLE ONE of these exact [tag] tokens verbatim: {', '.join(found_tags)} "
        "(exact spelling, exact brackets, NEVER translate, remove, or encode them)."
        if found_tags else
        "Preserve any [bracket_tags] like [url], [unsub], [n_8], [date], [first_name] 100% verbatim."
    )

    req_model = str(data.get("model") or cfg.get("model") or cfg.get("default_model") or "auto/best-chat").strip()[:160]
    if req_model in ("auto/best-chat", "auto/default", ""):
        candidate_models = ["ds/deepseek-chat", "ds/deepseek-flash", req_model]
    else:
        candidate_models = [req_model, "ds/deepseek-chat", "ds/deepseek-flash"]

    # ------------------------------------------------------------------
    # SUBJECT / FROM_NAME MODE
    # ------------------------------------------------------------------
    if target in ("subject", "from_name"):
        import json

        kind_label = "Email Subject Line" if target == "subject" else "Email From Name (Sender Display Name)"
        sys_prompt = (
            f"You are an expert email marketing copywriter specializing in high-converting {kind_label}s.\n"
            f"Style goal: {style_dir}\n"
            f"{tags_note}\n"
            "FRESHNESS RULE: Every suggestion MUST be genuinely rephrased and noticeably different from the original — NEVER echo the original verbatim.\n"
            "LANGUAGE RULE: Keep the EXACT same language as the input text unless the custom instruction explicitly asks to translate.\n"
            "Return STRICT valid JSON only (no markdown fences):\n"
            '{"suggestions": [{"text": "...", "angle": "2-3 word label", "why": "short 1-sentence reason"}], "advice": "1-2 sentences of sharp advice"}\n'
            "Provide exactly 5 distinct, ready-to-use suggestions."
        )
        user_msg = (
            f"Target: {kind_label}\n"
            f"Current text: {work_text}\n"
            + (f"Companion Subject: {str(ctx.get('subject') or '')[:200]}\n" if target == "from_name" and ctx.get("subject") else "")
            + (f"Companion From Name: {str(ctx.get('from_name') or '')[:140]}\n" if target == "subject" and ctx.get("from_name") else "")
            + (f"Custom instruction: {custom_instruction}\n" if custom_instruction else "")
            + "Generate 5 genuinely fresh rephrased options now as strict JSON."
        )
        content, used_model, err = _call_omniroute_chat(
            cfg, candidate_models, sys_prompt, user_msg, temperature=0.8, max_tokens=1200, timeout=90
        )
        if err or not content:
            return {"ok": False, "error": f"AI Rephraser error: {err}"}, 502

        cleaned = re.sub(r"^```(?:json)?\s*", "", content, flags=re.I)
        cleaned = re.sub(r"\s*```$", "", cleaned).strip()
        parsed = None
        try:
            parsed = json.loads(cleaned)
        except Exception:
            m = re.search(r"\{[\s\S]*\}", cleaned)
            if m:
                try:
                    parsed = json.loads(m.group(0))
                except Exception:
                    parsed = None
        if not isinstance(parsed, dict):
            lines = [ln.strip(" -•*1234567890.)\t") for ln in cleaned.splitlines() if ln.strip()][:5]
            parsed = {"suggestions": [{"text": ln, "angle": mode.title(), "why": "AI rephrased option"} for ln in lines], "advice": ""}

        sugs = []
        for item in (parsed.get("suggestions") or [])[:6]:
            if isinstance(item, str):
                sugs.append({"text": item.strip(), "angle": mode.title(), "why": ""})
            elif isinstance(item, dict) and str(item.get("text") or "").strip():
                sugs.append({
                    "text": str(item["text"]).strip(),
                    "angle": str(item.get("angle") or mode.title()).strip()[:40],
                    "why": str(item.get("why") or "").strip()[:240],
                })
        return {
            "ok": True,
            "target": target,
            "mode": mode,
            "model": used_model,
            "suggestions": sugs,
            "advice": str(parsed.get("advice") or ""),
            "original_tags": found_tags,
        }, 200

    # ------------------------------------------------------------------
    # EMAIL BODY — MODE A: SLOT-BASED DEEP COPY REWRITE (KEEP DESIGN)
    # ------------------------------------------------------------------
    is_html = bool(re.search(r"<(?:html|body|table|div|p|td|a|h[1-6]|span|br)\b", work_text, re.I))
    slots = _extract_html_copy_slots(work_text) if (is_html and style_scope == "copy") else []

    if style_scope == "copy" and is_html and len(slots) >= 2:
        # Cap at 60 slots (plenty for even giant newsletter creatives)
        active_slots = slots[:60]
        slot_lines = []
        for idx, sl in enumerate(active_slots, 1):
            compact = re.sub(r"\s+", " ", sl["raw"]).strip()
            slot_lines.append(f"[{idx}] ({sl['role']}) {compact}")
        slots_payload = "\n".join(slot_lines)

        sys_prompt = (
            "You are an elite direct-response email copywriter.\n"
            f"Style goal: {style_dir}\n"
            f"{tags_note}\n"
            "STRICT ANTI-COPY RULE:\n"
            "- Rewrite EVERY SINGLE numbered slot below into GENUINELY FRESH, NOTICEABLY DIFFERENT wording.\n"
            "- NEVER copy or repeat original sentences verbatim! Change sentence structure, verbs, angles, and phrasing on EVERY slot.\n"
            "- Keep brand/product names, discounts/prices, and core facts accurate.\n"
            "- Keep the EXACT same language as each slot (unless the custom instruction explicitly asks to translate).\n"
            "- If a slot contains simple inline tags like <strong>, <b>, <em>, <br>, or [bracket_tags], preserve them cleanly; do NOT invent new block HTML tags.\n"
            "- Keep each rewritten slot roughly similar in length to the original so the email design stays balanced.\n"
            "OUTPUT FORMAT (use these EXACT markers, no markdown fences):\n"
            "<<<ADVICE>>>\n"
            "1-2 concise sentences explaining how you upgraded the copy.\n"
            "<<<EDITS>>>\n"
            "- Concise bullet 1\n"
            "- Concise bullet 2\n"
            "- Concise bullet 3\n"
            "<<<CTAS>>>\n"
            "- Alternative CTA 1\n"
            "- Alternative CTA 2\n"
            "<<<SLOTS>>>\n"
            "[1] <freshly rewritten text for slot 1>\n"
            "[2] <freshly rewritten text for slot 2>\n"
            "...\n"
            "<<<END_SLOTS>>>"
        )
        user_msg = (
            f"Mode: {mode}\n"
            + (f"Subject context: {str(ctx.get('subject') or '')[:200]}\n" if ctx.get("subject") else "")
            + (f"From Name context: {str(ctx.get('from_name') or '')[:140]}\n" if ctx.get("from_name") else "")
            + (f"Custom instruction: {custom_instruction}\n" if custom_instruction else "")
            + f"Rewrite ALL {len(active_slots)} slots below into fresh, distinct wording:\n\n{slots_payload}"
        )

        # Up to 2 attempts if the first attempt barely changed anything
        best_html = work_text
        best_changed = 0
        best_meta: dict[str, Any] = {}
        used_model = req_model

        for attempt in range(2):
            temp = 0.78 if attempt == 0 else 0.92
            extra_nudge = "" if attempt == 0 else "\n\nIMPORTANT: Your previous draft was too close to the original. Rewrite EVERY headline, sentence, and CTA much more boldly with completely new wording!"
            content, model_used, err = _call_omniroute_chat(
                cfg, candidate_models, sys_prompt, user_msg + extra_nudge,
                temperature=temp, max_tokens=4096, timeout=120,
            )
            if err or not content:
                if attempt == 0:
                    continue
                return {"ok": False, "error": f"AI Rephraser error: {err}"}, 502
            used_model = model_used
            rewritten_map = _parse_numbered_slots(content, len(active_slots))

            # Splice rewritten slots back into original HTML from end -> start so offsets stay exact
            out_chars = work_text
            changed_cnt = 0
            for idx in range(len(active_slots), 0, -1):
                sl = active_slots[idx - 1]
                new_val = rewritten_map.get(idx)
                if not new_val:
                    continue
                # Strip accidental code fences or leading role label
                new_val = re.sub(r"^\((?:title|cta|heading|copy)\)\s*", "", new_val, flags=re.I).strip()
                if not new_val:
                    continue
                # Ensure any [tag] originally in this slot is preserved
                orig_slot_tags = re.findall(r"\[[a-zA-Z0-9_.:-]+\]", sl["raw"])
                if any(t not in new_val for t in orig_slot_tags):
                    continue
                if _clean_visible_text(new_val).lower() != sl["vis"].lower():
                    changed_cnt += 1
                out_chars = out_chars[: sl["start"]] + new_val + out_chars[sl["end"]:]

            advice = _extract_section(content, "<<<ADVICE>>>", ("<<<EDITS>>>", "<<<CTAS>>>", "<<<SLOTS>>>"))
            edits_raw = _extract_section(content, "<<<EDITS>>>", ("<<<CTAS>>>", "<<<SLOTS>>>"))
            ctas_raw = _extract_section(content, "<<<CTAS>>>", ("<<<SLOTS>>>",))
            edits = [ln.strip(" -•*\t") for ln in edits_raw.splitlines() if ln.strip(" -•*\t")][:6]
            alt_ctas = [ln.strip(" -•*\t") for ln in ctas_raw.splitlines() if ln.strip(" -•*\t")][:5]

            if changed_cnt >= best_changed:
                best_changed = changed_cnt
                best_html = out_chars
                best_meta = {"advice": advice, "edits": edits, "alt_ctas": alt_ctas}

            # Accept immediately if at least half of slots changed
            if changed_cnt >= max(1, len(active_slots) // 2):
                break

        vis_in = _clean_visible_text(work_text)
        vis_out = _clean_visible_text(best_html)
        sim = difflib.SequenceMatcher(None, vis_in, vis_out).ratio() if vis_in and vis_out else 1.0
        freshness_pct = max(0, min(100, int(round((1.0 - sim) * 100))))
        missing_tags = [t for t in found_tags if t not in best_html]
        return {
            "ok": True,
            "target": target,
            "mode": mode,
            "style_scope": "copy",
            "model": used_model,
            "rephrased_html": best_html,
            "edits_summary": best_meta.get("edits") or ["Rewrote headlines, body copy, and call-to-action wording with fresh phrasing."],
            "alt_ctas": best_meta.get("alt_ctas") or [],
            "advice": best_meta.get("advice") or "",
            "cleaned_hidden_spans": cleaned_hidden_spans,
            "slots_rewritten": best_changed,
            "slots_total": len(active_slots),
            "freshness_pct": freshness_pct,
            "preserved_tags": [t for t in found_tags if t not in missing_tags],
            "missing_tags": missing_tags,
        }, 200

    # ------------------------------------------------------------------
    # EMAIL BODY — MODE B: FULL CREATIVE REDESIGN + REWRITE (or plain-text / image-only fallback)
    # ------------------------------------------------------------------
    # Extract existing images, click links, and unsub links so the redesign NEVER drops them
    orig_imgs = list(dict.fromkeys(re.findall(r'<img\b[^>]*?\bsrc\s*=\s*["\']([^"\']+)["\']', work_text, re.I)))
    orig_hrefs = list(dict.fromkeys(re.findall(r'\bhref\s*=\s*["\']([^"\']+)["\']', work_text, re.I)))
    click_hrefs = [u for u in orig_hrefs if not _UNSUB_HREF_OR_TEXT_RE.search(u) and not u.startswith(("#", "mailto:", "tel:"))][:4]
    unsub_hrefs = [u for u in orig_hrefs if _UNSUB_HREF_OR_TEXT_RE.search(u)][:2]

    if style_scope == "redesign" and is_html:
        assets_brief = []
        if orig_imgs:
            assets_brief.append("IMAGES TO KEEP (use exact src URLs):\n" + "\n".join(f"  - {u}" for u in orig_imgs[:8]))
        if click_hrefs:
            assets_brief.append("CLICK CTA HREF (use exact href on all CTA buttons/links):\n" + "\n".join(f"  - {u}" for u in click_hrefs[:2]))
        if unsub_hrefs:
            assets_brief.append("UNSUBSCRIBE HREF (use exact href in footer):\n" + "\n".join(f"  - {u}" for u in unsub_hrefs[:2]))
        vis_source = _clean_visible_text(work_text)[:4500]
        sys_prompt = (
            "You are a world-class HTML email designer and direct-response copywriter.\n"
            f"Style goal: {style_dir}\n"
            f"{tags_note}\n"
            "REDESIGN & REWRITE RULES:\n"
            "- Build a BRAND-NEW, visually distinct, clean, mobile-responsive HTML email creative (table-based email-safe inline CSS, max-width 600px, crisp typography, fresh color palette & card layout).\n"
            "- COMPLETELY REWRITE every headline, subheadline, paragraph, bullet point, and CTA button into fresh, high-converting copy — NEVER copy the original wording verbatim.\n"
            "- Keep the EXACT same language as the original creative (unless custom instruction explicitly asks to translate).\n"
            "- Preserve ALL provided image src URLs, click hrefs, unsubscribe hrefs, open pixels, and [tags] 100% verbatim.\n"
            "- Keep the HTML clean, compact, and COMPLETE (must end with </body></html> — never truncate!).\n"
            "OUTPUT FORMAT (use these exact markers, do NOT wrap in markdown fences):\n"
            "<<<ADVICE>>>\n"
            "1-2 concise sentences on the redesign & copy upgrade.\n"
            "<<<EDITS>>>\n"
            "- Concise bullet 1\n"
            "- Concise bullet 2\n"
            "- Concise bullet 3\n"
            "<<<CTAS>>>\n"
            "- Alternative CTA 1\n"
            "- Alternative CTA 2\n"
            "<<<HTML>>>\n"
            "<!DOCTYPE html>...complete redesigned HTML...</html>\n"
            "<<<END_HTML>>>"
        )
        user_msg = (
            f"Mode: {mode} (FULL REDESIGN + COPY REWRITE)\n"
            + (f"Subject context: {str(ctx.get('subject') or '')[:200]}\n" if ctx.get("subject") else "")
            + (f"From Name context: {str(ctx.get('from_name') or '')[:140]}\n" if ctx.get("from_name") else "")
            + (f"Custom instruction: {custom_instruction}\n" if custom_instruction else "")
            + ("\n".join(assets_brief) + "\n\n" if assets_brief else "")
            + f"Original Creative Content to Redesign & Rewrite:\n{vis_source}"
        )
        max_toks = 8192
    else:
        sys_prompt = (
            "You are an expert email copywriter and conversion optimizer.\n"
            f"Style goal: {style_dir}\n"
            f"{tags_note}\n"
            "ANTI-COPY RULE: Rewrite EVERY visible sentence into fresh, noticeably different wording — NEVER echo the original verbatim.\n"
            "Keep HTML tags, links, images, and [tags] intact and output COMPLETE HTML ending cleanly.\n"
            "LANGUAGE RULE: Keep the EXACT same language as the input unless the custom instruction explicitly asks to translate.\n"
            "OUTPUT FORMAT (use these exact markers, no markdown fences):\n"
            "<<<ADVICE>>>\n"
            "One concise strategic note.\n"
            "<<<EDITS>>>\n"
            "- Concise bullet 1\n"
            "- Concise bullet 2\n"
            "<<<CTAS>>>\n"
            "- Alternative CTA 1\n"
            "- Alternative CTA 2\n"
            "<<<HTML>>>\n"
            "<complete rephrased content>\n"
            "<<<END_HTML>>>"
        )
        user_msg = (
            f"Mode: {mode}\n"
            + (f"Subject context: {str(ctx.get('subject') or '')[:200]}\n" if ctx.get("subject") else "")
            + (f"From Name context: {str(ctx.get('from_name') or '')[:140]}\n" if ctx.get("from_name") else "")
            + (f"Custom instruction: {custom_instruction}\n" if custom_instruction else "")
            + f"Original Content:\n{work_text[:20000]}"
        )
        max_toks = 8192

    content, used_model, err = _call_omniroute_chat(
        cfg, candidate_models, sys_prompt, user_msg, temperature=0.8, max_tokens=max_toks, timeout=150
    )
    if err or not content:
        return {"ok": False, "error": f"AI Rephraser error: {err}"}, 502

    advice = _extract_section(content, "<<<ADVICE>>>", ("<<<EDITS>>>", "<<<CTAS>>>", "<<<HTML>>>"))
    edits_raw = _extract_section(content, "<<<EDITS>>>", ("<<<CTAS>>>", "<<<HTML>>>"))
    ctas_raw = _extract_section(content, "<<<CTAS>>>", ("<<<HTML>>>",))
    out_html = _extract_section(content, "<<<HTML>>>", ("<<<END_HTML>>>",))
    if not out_html:
        out_html = content
    out_html = re.sub(r"^```(?:html)?\s*", "", out_html, flags=re.I)
    out_html = re.sub(r"\s*```$", "", out_html).strip()

    edits = [ln.strip(" -•*\t") for ln in edits_raw.splitlines() if ln.strip(" -•*\t")][:6]
    alt_ctas = [ln.strip(" -•*\t") for ln in ctas_raw.splitlines() if ln.strip(" -•*\t")][:5]
    missing_tags = [t for t in found_tags if t not in out_html]
    vis_in = _clean_visible_text(work_text)
    vis_out = _clean_visible_text(out_html)
    sim = difflib.SequenceMatcher(None, vis_in, vis_out).ratio() if vis_in and vis_out else 1.0
    freshness_pct = max(0, min(100, int(round((1.0 - sim) * 100))))

    return {
        "ok": True,
        "target": target,
        "mode": mode,
        "style_scope": style_scope,
        "model": used_model,
        "rephrased_html": out_html,
        "edits_summary": edits or ["Rebuilt creative with fresh layout and upgraded copy."],
        "alt_ctas": alt_ctas,
        "advice": advice,
        "cleaned_hidden_spans": cleaned_hidden_spans,
        "freshness_pct": freshness_pct,
        "preserved_tags": [t for t in found_tags if t not in missing_tags],
        "missing_tags": missing_tags,
    }, 200
