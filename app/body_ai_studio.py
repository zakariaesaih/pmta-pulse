"""AI Body Studio Engine — Image-to-HTML (Vision) + Auto-Detect Language & Slot-Based Translation.

Shared identically between Main App (/opt/mailflow-jm/app) and PMTA Pulse (/opt/pmta-tester/app).
Calls OmniRoute OpenAI-compatible chat/vision endpoints using each app's configured AI settings.
"""

from __future__ import annotations

import base64
import html as html_lib
import io
import ipaddress
import json
import logging
import re
import socket
import struct
import time
import urllib.parse
from typing import Any

import requests

from app.ai_rephrase_engine import (
    _COHESIVE_TAG_RE,
    _HAS_LETTERS_RE,
    _INLINE_A_RE,
    _STRUCTURAL_INNER_RE,
    _UNSUB_HREF_OR_TEXT_RE,
    _call_omniroute_chat,
    _clean_visible_text,
    _parse_numbered_slots,
    strip_hidden_injector_spans,
)

log = logging.getLogger(__name__)

_MAX_IMAGE_BYTES = 8 * 1024 * 1024  # 8 MB
_MAX_LOGO_BYTES = 2 * 1024 * 1024   # 2 MB
_DATA_URL_RE = re.compile(r"^data:(image/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$", re.I)

_VISION_MODELS = [
    "auto/best-vision",
    "auto/pro-vision",
    "ds/deepseek-v4-flash",
    "ds/deepseek-v4-pro-none",
    "auto/vision",
    "auto/multimodal",
]

_TRANSLATE_MODELS = [
    "auto/best-fast",
    "auto/best-chat",
    "ds/deepseek-v4-flash-none",
    "ds/deepseek-v4-pro-none",
    "auto/fast",
]

_DETECT_MODELS = [
    "auto/best-fast",
    "ds/deepseek-v4-flash-none",
    "auto/best-chat",
    "auto/fast",
]


def _is_safe_public_url(url: str) -> tuple[bool, str]:
    """Ensure image URL is HTTP(S) and does not resolve to private/loopback/metadata IPs (SSRF protection)."""
    try:
        parsed = urllib.parse.urlparse(url)
    except Exception:
        return False, "Invalid image URL"
    if parsed.scheme not in ("http", "https"):
        return False, "Only http:// or https:// image URLs are allowed"
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False, "Missing hostname in image URL"
    if host in ("localhost", "127.0.0.1", "::1", "0.0.0.0") or host.endswith(".local") or host.endswith(".internal"):
        return False, "Local/internal image hosts are not allowed"
    try:
        infos = socket.getaddrinfo(host, None)
        for info in infos:
            ip_str = info[4][0]
            ip = ipaddress.ip_address(ip_str)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved:
                return False, "Private/internal IP addresses are not allowed for image fetch"
    except Exception as exc:
        return False, f"Could not resolve image host: {exc}"
    return True, ""


def _fetch_image_as_data_url(image_url: str) -> tuple[str, str]:
    """Download a public image URL safely and encode as a base64 data URL."""
    ok, err = _is_safe_public_url(image_url)
    if not ok:
        return "", err
    try:
        resp = requests.get(
            image_url,
            timeout=20,
            stream=True,
            allow_redirects=True,
            headers={"User-Agent": "Mozilla/5.0 (compatible; AURA-BodyStudio/1.0)"},
        )
        if resp.status_code != 200:
            return "", f"Image URL returned HTTP {resp.status_code}"
        # Re-validate final redirect host
        if resp.url and resp.url != image_url:
            ok2, err2 = _is_safe_public_url(resp.url)
            if not ok2:
                return "", err2
        ctype = str(resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if not ctype.startswith("image/"):
            # Infer from extension if server sent octet-stream
            low = image_url.lower().split("?")[0]
            if low.endswith(".png"):
                ctype = "image/png"
            elif low.endswith((".jpg", ".jpeg")):
                ctype = "image/jpeg"
            elif low.endswith(".webp"):
                ctype = "image/webp"
            elif low.endswith(".gif"):
                ctype = "image/gif"
            else:
                return "", f"URL did not return an image (Content-Type: {ctype or 'unknown'})"
        if ctype == "image/jpg":
            ctype = "image/jpeg"
        if ctype not in ("image/png", "image/jpeg", "image/webp", "image/gif"):
            return "", f"Unsupported image format: {ctype}"

        chunks: list[bytes] = []
        total = 0
        for chunk in resp.iter_content(chunk_size=65536):
            if not chunk:
                continue
            total += len(chunk)
            if total > _MAX_IMAGE_BYTES:
                return "", "Image exceeds 8 MB size limit"
            chunks.append(chunk)
        raw = b"".join(chunks)
        if not raw:
            return "", "Downloaded image was empty"
        b64 = base64.b64encode(raw).decode("ascii")
        return f"data:{ctype};base64,{b64}", ""
    except Exception as exc:
        return "", f"Failed to download image: {str(exc)[:200]}"


def _call_omniroute_vision(
    cfg: dict[str, Any],
    candidate_models: list[str],
    sys_prompt: str,
    user_text: str,
    image_data_url: str,
    *,
    temperature: float = 0.25,
    max_tokens: int = 6144,
    timeout: int = 120,
) -> tuple[str, str, str]:
    """Call OmniRoute OpenAI-compatible vision chat completions with fallback chain."""
    endpoint = f"{cfg['base_url']}/chat/completions"
    headers = {
        "Authorization": f"Bearer {cfg['api_key']}",
        "Content-Type": "application/json",
    }
    seen: set[str] = set()
    models: list[str] = []
    for m in candidate_models:
        mm = str(m or "").strip()
        if mm and mm not in seen:
            seen.add(mm)
            models.append(mm)

    last_err = ""
    for cand in models:
        try:
            resp = requests.post(
                endpoint,
                headers=headers,
                json={
                    "model": cand,
                    "messages": [
                        {"role": "system", "content": sys_prompt},
                        {
                            "role": "user",
                            "content": [
                                {"type": "text", "text": user_text},
                                {"type": "image_url", "image_url": {"url": image_data_url, "detail": "high"}},
                            ],
                        },
                    ],
                    "temperature": temperature,
                    "max_tokens": max_tokens,
                },
                timeout=timeout,
            )
            if resp.status_code == 200:
                body = resp.json() or {}
                content = (((body.get("choices") or [{}])[0].get("message") or {}).get("content") or "").strip()
                if content:
                    return content, str(body.get("model") or cand), ""
                last_err = f"{cand}: empty response"
                continue
            last_err = f"OmniRoute HTTP {resp.status_code}: {resp.text[:220]}"
        except Exception as exc:
            last_err = str(exc)[:240]
    return "", "", last_err or "Vision model returned empty output"


def _strip_code_fences(raw: str) -> str:
    txt = str(raw or "").strip()
    m = re.search(r"```(?:html|htm|json)?\s*\n([\s\S]*?)```", txt, re.I)
    if m:
        txt = m.group(1).strip()
    return txt.strip()


def _parse_json_object(raw: str) -> dict[str, Any] | None:
    """Extract and parse the first valid JSON object from an LLM response."""
    txt = _strip_code_fences(raw)
    for candidate in (txt,):
        try:
            obj = json.loads(candidate)
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    start = txt.find("{")
    end = txt.rfind("}")
    if start != -1 and end > start:
        try:
            obj = json.loads(txt[start : end + 1])
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    return None


def _read_image_dimensions(raw: bytes) -> tuple[int, int]:
    """Pure-Python PNG/GIF/JPEG/WebP dimension reader (works with or without Pillow)."""
    if not raw or len(raw) < 16:
        return 0, 0
    # PNG
    if raw[:8] == b"\x89PNG\r\n\x1a\n" and len(raw) >= 24:
        w, h = struct.unpack(">II", raw[16:24])
        return int(w), int(h)
    # GIF
    if raw[:6] in (b"GIF87a", b"GIF89a") and len(raw) >= 10:
        w, h = struct.unpack("<HH", raw[6:10])
        return int(w), int(h)
    # WebP
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP" and len(raw) >= 30:
        chunk = raw[12:16]
        if chunk == b"VP8 " and len(raw) >= 30:
            w = struct.unpack("<H", raw[26:28])[0] & 0x3FFF
            h = struct.unpack("<H", raw[28:30])[0] & 0x3FFF
            return int(w), int(h)
        if chunk == b"VP8L" and len(raw) >= 25:
            bits = struct.unpack("<I", raw[21:25])[0]
            return int((bits & 0x3FFF) + 1), int(((bits >> 14) & 0x3FFF) + 1)
        if chunk == b"VP8X" and len(raw) >= 30:
            w = 1 + int.from_bytes(raw[24:27], "little")
            h = 1 + int.from_bytes(raw[27:30], "little")
            return w, h
    # JPEG
    if raw[:2] == b"\xff\xd8":
        i = 2
        n = len(raw)
        while i + 9 < n:
            if raw[i] != 0xFF:
                i += 1
                continue
            while i < n and raw[i] == 0xFF:
                i += 1
            if i >= n:
                break
            marker = raw[i]
            i += 1
            if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
                continue
            if i + 2 > n:
                break
            seg_len = struct.unpack(">H", raw[i : i + 2])[0]
            if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                if i + 7 <= n:
                    h, w = struct.unpack(">HH", raw[i + 3 : i + 7])
                    return int(w), int(h)
                break
            i += max(2, seg_len)
    return 0, 0


def _rgb_to_hex(r: int, g: int, b: int) -> str:
    return f"#{max(0, min(255, int(r))):02x}{max(0, min(255, int(g))):02x}{max(0, min(255, int(b))):02x}"


def _extract_image_metrics(raw: bytes, client_meta: dict[str, Any] | None = None) -> dict[str, Any]:
    """Extract pixel dimensions, aspect ratio, edge/card backgrounds, and dominant palette."""
    w, h = _read_image_dimensions(raw)
    outer_bg = ""
    card_bg = ""
    palette: list[str] = []

    try:
        from PIL import Image  # type: ignore

        im = Image.open(io.BytesIO(raw)).convert("RGB")
        w, h = im.size
        # Downscale for fast color sampling
        small = im.copy()
        small.thumbnail((160, 260))
        sw, sh = small.size
        px = small.load()

        # Sample outer border pixels for outer background
        border_counts: dict[tuple[int, int, int], int] = {}
        for x in range(sw):
            for y in (0, 1, max(0, sh - 2), sh - 1):
                c = px[x, y]
                q = (c[0] // 8 * 8, c[1] // 8 * 8, c[2] // 8 * 8)
                border_counts[q] = border_counts.get(q, 0) + 1
        for y in range(sh):
            for x in (0, 1, max(0, sw - 2), sw - 1):
                c = px[x, y]
                q = (c[0] // 8 * 8, c[1] // 8 * 8, c[2] // 8 * 8)
                border_counts[q] = border_counts.get(q, 0) + 1
        if border_counts:
            top_b = max(border_counts.items(), key=lambda kv: kv[1])[0]
            # Average actual border pixels close to top_b for exact hex
            near = [
                px[x, y]
                for x in range(0, sw, 2)
                for y in (0, sh - 1)
                if abs(px[x, y][0] - top_b[0]) <= 12 and abs(px[x, y][1] - top_b[1]) <= 12 and abs(px[x, y][2] - top_b[2]) <= 12
            ]
            if near:
                outer_bg = _rgb_to_hex(
                    sum(c[0] for c in near) // len(near),
                    sum(c[1] for c in near) // len(near),
                    sum(c[2] for c in near) // len(near),
                )
            else:
                outer_bg = _rgb_to_hex(*top_b)

        # Quantize whole image into 12 representative colors
        pal_im = small.quantize(colors=12, method=2).convert("RGB")
        cols = pal_im.getcolors(maxcolors=256) or []
        cols.sort(key=lambda item: item[0], reverse=True)
        seen_rgb: list[tuple[int, int, int]] = []
        for _cnt, rgb in cols:
            if any(abs(rgb[0] - o[0]) + abs(rgb[1] - o[1]) + abs(rgb[2] - o[2]) < 36 for o in seen_rgb):
                continue
            seen_rgb.append(rgb)
            palette.append(_rgb_to_hex(*rgb))
            if len(palette) >= 8:
                break

        # Also check vibrant accent pixels (CTA buttons / colored banners)
        vibrant_counts: dict[tuple[int, int, int], int] = {}
        for y in range(sh):
            for x in range(sw):
                r, g, b = px[x, y]
                mx, mn = max(r, g, b), min(r, g, b)
                if mx - mn >= 55:
                    q = (r // 12 * 12, g // 12 * 12, b // 12 * 12)
                    vibrant_counts[q] = vibrant_counts.get(q, 0) + 1
        for q, _cnt in sorted(vibrant_counts.items(), key=lambda kv: kv[1], reverse=True)[:4]:
            hx = _rgb_to_hex(*q)
            if hx not in palette:
                palette.append(hx)
    except Exception:
        pass

    # Merge browser-sampled client_meta (valuable on PMTA Pulse where Pillow isn't installed)
    cm = client_meta if isinstance(client_meta, dict) else {}
    if not w and cm.get("width"):
        try:
            w = int(cm["width"])
        except Exception:
            pass
    if not h and cm.get("height"):
        try:
            h = int(cm["height"])
        except Exception:
            pass
    if not outer_bg and isinstance(cm.get("outer_bg"), str) and re.fullmatch(r"#[0-9a-fA-F]{6}", cm["outer_bg"].strip()):
        outer_bg = cm["outer_bg"].strip().lower()
    if not card_bg and isinstance(cm.get("card_bg"), str) and re.fullmatch(r"#[0-9a-fA-F]{6}", cm["card_bg"].strip()):
        card_bg = cm["card_bg"].strip().lower()
    if isinstance(cm.get("palette"), list):
        for hx in cm["palette"]:
            s = str(hx or "").strip().lower()
            if re.fullmatch(r"#[0-9a-fA-F]{6}", s) and s not in palette:
                palette.append(s)

    return {
        "width": w,
        "height": h,
        "aspect_ratio": round(w / h, 3) if (w and h) else 0.0,
        "outer_bg": outer_bg,
        "card_bg": card_bg,
        "palette": palette[:10],
    }


def _norm_hex(val: Any, fallback: str = "") -> str:
    s = str(val or "").strip()
    if re.fullmatch(r"#[0-9a-fA-F]{6}", s):
        return s.lower()
    if re.fullmatch(r"#[0-9a-fA-F]{3}", s):
        return ("#" + s[1] * 2 + s[2] * 2 + s[3] * 2).lower()
    return fallback


def _sanitize_and_optimize_email_html(
    raw_html: str,
    *,
    allowed_logo_src: str = "",
    include_open_pixel: bool = True,
    open_pixel_html: str = "",
    cta_href: str = "https://[redirect]/[url]",
    unsub_href: str = "https://[redirect]/[unsub]",
    detected_language: str = "",
) -> tuple[str, dict[str, Any]]:
    """Sanitize generated HTML, enforce email-client compatibility attributes, and return validation report."""
    html_out = _strip_code_fences(raw_html)

    # Extract from <!DOCTYPE or <html or <table if LLM wrapped stray commentary
    start_m = re.search(r"(<!DOCTYPE\s+html|<html\b|<table\b)", html_out, re.I)
    if start_m and start_m.start() > 0:
        html_out = html_out[start_m.start() :]
    end_m = re.search(r"</html>", html_out, re.I)
    if end_m:
        html_out = html_out[: end_m.end()]

    # 1. Security sanitization (zero JS, zero embedded frames/forms, zero event handlers)
    had_script = bool(re.search(r"<script\b", html_out, re.I))
    html_out = re.sub(r"<script\b[^>]*>[\s\S]*?</script>", "", html_out, flags=re.I)
    html_out = re.sub(r"<(?:iframe|object|embed|applet|form)\b[^>]*>[\s\S]*?</(?:iframe|object|embed|applet|form)>", "", html_out, flags=re.I)
    html_out = re.sub(r"<(?:iframe|object|embed|applet)\b[^>]*/?>", "", html_out, flags=re.I)
    html_out = re.sub(r'\s+on[a-z]+\s*=\s*(?:"[^"]*"|\'[^\']*\'|[^\s>]+)', "", html_out, flags=re.I)
    html_out = re.sub(r'(?i)(href|src)\s*=\s*(["\'])\s*(?:javascript|vbscript|data:text/html):[^"\']*\2', r'\1=\2#\2', html_out)

    # 2. Strip external CSS <link rel="stylesheet">
    had_ext_css = bool(re.search(r'<link\b[^>]*rel\s*=\s*["\']?stylesheet', html_out, re.I))
    html_out = re.sub(r'<link\b[^>]*rel\s*=\s*["\']?stylesheet[^>]*>', "", html_out, flags=re.I)

    # 3. Strip any hallucinated/broken <img> except the open pixel and user-supplied logo asset
    def _filter_img(m: re.Match[str]) -> str:
        tag = m.group(0)
        src_m = re.search(r'\bsrc\s*=\s*(?:"([^"]*)"|\'([^\']*)\')', tag, re.I)
        src = (src_m.group(1) if src_m and src_m.group(1) is not None else (src_m.group(2) if src_m else "")).strip()
        if "[open]" in src.lower():
            return tag
        if allowed_logo_src and (src == allowed_logo_src or src == "{{LOGO_ASSET}}"):
            return tag.replace("{{LOGO_ASSET}}", allowed_logo_src)
        return ""

    html_out = re.sub(r"<img\b[^>]*>", _filter_img, html_out, flags=re.I)
    if allowed_logo_src and "{{LOGO_ASSET}}" in html_out:
        html_out = html_out.replace("{{LOGO_ASSET}}", allowed_logo_src)

    # 4. Normalize email-safe <table> attributes (role="presentation", border="0", cellpadding, cellspacing)
    def _harden_table(m: re.Match[str]) -> str:
        attrs = m.group(1) or ""
        if not re.search(r'\brole\s*=', attrs, re.I):
            attrs += ' role="presentation"'
        if not re.search(r'\bborder\s*=', attrs, re.I):
            attrs += ' border="0"'
        if not re.search(r'\bcellpadding\s*=', attrs, re.I):
            attrs += ' cellpadding="0"'
        if not re.search(r'\bcellspacing\s*=', attrs, re.I):
            attrs += ' cellspacing="0"'
        return f"<table{attrs}>"

    html_out = re.sub(r"<table\b([^>]*)>", _harden_table, html_out, flags=re.I)

    # 5. Mirror inline background-color:#hex into HTML bgcolor="#hex" on body/table/tr/td for Outlook & Yahoo
    def _sync_bgcolor(m: re.Match[str]) -> str:
        tag_name = m.group(1)
        attrs = m.group(2) or ""
        if re.search(r'\bbgcolor\s*=', attrs, re.I):
            return m.group(0)
        st_m = re.search(r'\bstyle\s*=\s*(?:"([^"]*)"|\'([^\']*)\')', attrs, re.I)
        if not st_m:
            return m.group(0)
        st_val = st_m.group(1) if st_m.group(1) is not None else (st_m.group(2) or "")
        bg_m = re.search(r'(?:^|;)\s*background(?:-color)?\s*:\s*(#[0-9a-fA-F]{3,6})\b', st_val, re.I)
        if not bg_m:
            return m.group(0)
        hx = _norm_hex(bg_m.group(1))
        if not hx:
            return m.group(0)
        return f'<{tag_name}{attrs} bgcolor="{hx}">'

    html_out = re.sub(r"<(body|table|tr|td)\b([^>]*)>", _sync_bgcolor, html_out, flags=re.I)

    # 6. Replace accidental flexbox/grid inside inline styles with email-safe block display
    had_flex_before = bool(re.search(r"display\s*:\s*(?:inline-)?flex\b", html_out, re.I))
    had_grid_before = bool(re.search(r"display\s*:\s*(?:inline-)?grid\b", html_out, re.I))
    html_out = re.sub(r"display\s*:\s*(?:inline-)?(?:flex|grid)\b", "display:block", html_out, flags=re.I)

    # 7. Ensure CTA links have target="_blank" and never leave blank href=""
    def _harden_anchor(m: re.Match[str]) -> str:
        attrs = m.group(1) or ""
        href_m = re.search(r'\bhref\s*=\s*(?:"([^"]*)"|\'([^\']*)\')', attrs, re.I)
        if not href_m:
            attrs += f' href="{cta_href}"'
        else:
            hv = (href_m.group(1) if href_m.group(1) is not None else (href_m.group(2) or "")).strip()
            if hv in ("", "#", "https://example.com", "http://example.com", "URL", "LINK"):
                attrs = re.sub(r'\bhref\s*=\s*(?:"[^"]*"|\'[^\']*\')', f'href="{cta_href}"', attrs, count=1, flags=re.I)
        if not re.search(r'\btarget\s*=', attrs, re.I):
            attrs += ' target="_blank"'
        return f"<a{attrs}>"

    html_out = re.sub(r"<a\b([^>]*)>", _harden_anchor, html_out, flags=re.I)

    # 8. Wrap fragment in full email document if model returned bare <table>
    if not re.search(r"<html\b", html_out, re.I):
        lang_attr = ' lang="en"'
        html_out = (
            "<!DOCTYPE html>\n"
            f"<html{lang_attr}>\n"
            "<head>\n"
            '  <meta charset="UTF-8" />\n'
            '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n'
            '  <meta http-equiv="X-UA-Compatible" content="IE=edge" />\n'
            "  <style type=\"text/css\">\n"
            "    @media only screen and (max-width: 620px) {\n"
            "      .email-container { width: 100% !important; max-width: 100% !important; }\n"
            "      .mobile-pad { padding-left: 16px !important; padding-right: 16px !important; }\n"
            "    }\n"
            "  </style>\n"
            "</head>\n"
            '<body style="margin:0;padding:0;background-color:#f4f5f7;" bgcolor="#f4f5f7">\n'
            f"{html_out}\n"
            "</body>\n"
            "</html>"
        )
    else:
        if not re.search(r"<!DOCTYPE\s+html>", html_out, re.I):
            html_out = "<!DOCTYPE html>\n" + html_out
        if not re.search(r'name\s*=\s*["\']viewport["\']', html_out, re.I) and re.search(r"<head\b[^>]*>", html_out, re.I):
            html_out = re.sub(
                r"(<head\b[^>]*>)",
                r'\1\n  <meta charset="UTF-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
                html_out,
                count=1,
                flags=re.I,
            )

    # 9. Append open tracking pixel if requested
    if include_open_pixel and open_pixel_html and "[open]" not in html_out.lower():
        if re.search(r"</body>", html_out, re.I):
            html_out = re.sub(r"</body>", f"  {open_pixel_html}\n</body>", html_out, count=1, flags=re.I)
        else:
            html_out = html_out.rstrip() + "\n" + open_pixel_html

    # 10. Compute Email Compatibility Validation Report
    table_count = len(re.findall(r"<table\b", html_out, re.I))
    pres_count = len(re.findall(r'<table\b[^>]*role\s*=\s*["\']presentation["\']', html_out, re.I))
    inline_count = len(re.findall(r'\bstyle\s*=\s*["\'][^"\']+', html_out, re.I))
    bgcolor_count = len(re.findall(r'\bbgcolor\s*=\s*["\']#[0-9a-fA-F]{3,6}["\']', html_out, re.I))
    link_count = len(re.findall(r"<a\b[^>]*href\s*=", html_out, re.I))
    has_viewport = bool(re.search(r'name\s*=\s*["\']viewport["\']', html_out, re.I))
    has_max_w = bool(re.search(r"max-width\s*:\s*\d+px", html_out, re.I))
    has_safe_font = bool(re.search(r"font-family\s*:[^;\"']*(?:arial|helvetica|verdana|georgia|tahoma|sans-serif|serif)", html_out, re.I))
    has_js_now = bool(re.search(r"<script\b|\bon[a-z]+\s*=|javascript:", html_out, re.I))
    has_flex_now = bool(re.search(r"display\s*:\s*(?:inline-)?(?:flex|grid)\b", html_out, re.I))
    has_ext_css_now = bool(re.search(r'<link\b[^>]*rel\s*=\s*["\']?stylesheet', html_out, re.I))

    checks = [
        {
            "ok": table_count >= 1,
            "level": "pass" if table_count >= 1 else "fail",
            "label": f"Table-based layout ({table_count} table{'s' if table_count != 1 else ''})",
            "detail": f"{pres_count}/{table_count} tables use role=\"presentation\" & border=\"0\"",
        },
        {
            "ok": inline_count >= 3,
            "level": "pass" if inline_count >= 3 else "warn",
            "label": f"Inline CSS ({inline_count} styled elements)",
            "detail": "Styles applied inline for Gmail, Outlook, Yahoo & Apple Mail",
        },
        {
            "ok": bgcolor_count >= 1,
            "level": "pass" if bgcolor_count >= 1 else "warn",
            "label": f"Email HTML attributes ({bgcolor_count} bgcolor)",
            "detail": "bgcolor, align, cellpadding & cellspacing set for Outlook/Yahoo",
        },
        {
            "ok": not has_flex_now and not has_ext_css_now,
            "level": "pass" if (not has_flex_now and not has_ext_css_now) else "warn",
            "label": "No Flexbox / Grid / External CSS",
            "detail": (
                "Cleaned unsupported layout rules automatically"
                if (had_flex_before or had_grid_before or had_ext_css)
                else "Pure email-safe CSS only"
            ),
        },
        {
            "ok": not has_js_now,
            "level": "pass" if not has_js_now else "fail",
            "label": "Sanitized & Zero JavaScript",
            "detail": "Removed scripts/handlers" if had_script else "No scripts or unsafe URLs",
        },
        {
            "ok": has_viewport and has_max_w,
            "level": "pass" if (has_viewport and has_max_w) else "warn",
            "label": "Mobile Responsive",
            "detail": "Fluid width + max-width container & mobile viewport meta",
        },
        {
            "ok": has_safe_font,
            "level": "pass" if has_safe_font else "warn",
            "label": "Email-Safe Typography",
            "detail": "Uses standard email-safe font stack",
        },
        {
            "ok": link_count >= 1,
            "level": "pass" if link_count >= 1 else "warn",
            "label": f"Editable CTA & Links ({link_count})",
            "detail": "All links open in new tab & remain user-editable",
        },
    ]

    score = 100
    for c in checks:
        if c["level"] == "fail":
            score -= 22
        elif c["level"] == "warn":
            score -= 7
    score = max(10, min(100, score))
    grade = "Excellent" if score >= 90 else ("Good" if score >= 75 else "Needs Review")

    validation = {
        "score": score,
        "grade": grade,
        "clients": {
            "gmail": table_count >= 1 and inline_count >= 3 and not has_js_now,
            "outlook": table_count >= 1 and bgcolor_count >= 1 and not has_flex_now,
            "yahoo": table_count >= 1 and inline_count >= 3 and not has_ext_css_now,
            "apple_mail": table_count >= 1 and has_viewport and not has_js_now,
        },
        "metrics": {
            "table_count": table_count,
            "inline_style_count": inline_count,
            "bgcolor_count": bgcolor_count,
            "link_count": link_count,
            "has_viewport": has_viewport,
            "has_safe_font": has_safe_font,
            "has_js": has_js_now,
            "has_flex_or_grid": has_flex_now,
        },
        "checks": checks,
    }
    return html_out, validation


def run_image_to_html(cfg: dict[str, Any], data: dict[str, Any]) -> tuple[dict[str, Any], int]:
    """2-Stage Vision AI Image-to-HTML Email Generator.

    Pipeline:
      1. Image validation, pixel dimensions & color palette extraction
      2. AI Vision Analysis: OCR text extraction, layout/section hierarchy, colors & CTA button detection
      3. AI Vision Email HTML Reconstruction: Table-based responsive inline-CSS email matching original design
      4. Email CSS Optimization, Security Sanitization & Compatibility Validation
    """
    t0 = time.monotonic()
    if not cfg.get("api_key"):
        return {"ok": False, "error": "OmniRoute API key is not configured yet in AI settings."}, 400

    image_data_url = str(data.get("image_data_url") or "").strip()
    image_url = str(data.get("image_url") or "").strip()
    logo_data_url = str(data.get("logo_data_url") or "").strip()
    logo_url = str(data.get("logo_url") or "").strip()
    style = str(data.get("style") or "faithful_email").strip().lower()
    if style in ("styled_email", "faithful", "faithful_email"):
        style = "faithful_email"
    elif style != "minimal_text":
        style = "faithful_email"

    link_mode = str(data.get("link_mode") or "tracking").strip().lower()
    if link_mode not in ("tracking", "placeholder"):
        link_mode = "tracking"

    include_open_pixel = bool(data.get("include_open_pixel", True))
    source_html = str(data.get("source_html") or "")
    extra_instruction = str(data.get("extra_instruction") or "").strip()[:500]
    client_meta = data.get("image_meta") if isinstance(data.get("image_meta"), dict) else {}

    # ── Stage 0: Validate & decode main image ────────────────────────────────
    raw_img_bytes = b""
    if image_data_url:
        m = _DATA_URL_RE.match(image_data_url)
        if not m:
            return {"ok": False, "error": "Invalid image data. Upload or paste a PNG, JPG, WebP, or GIF image."}, 400
        mime = m.group(1).lower()
        if mime == "image/jpg":
            mime = "image/jpeg"
        b64_clean = re.sub(r"\s+", "", m.group(2))
        if len(b64_clean) * 3 // 4 > _MAX_IMAGE_BYTES:
            return {"ok": False, "error": "Image is too large (max 8 MB)."}, 400
        try:
            raw_img_bytes = base64.b64decode(b64_clean)
        except Exception:
            return {"ok": False, "error": "Image base64 data is corrupted."}, 400
        image_data_url = f"data:{mime};base64,{b64_clean}"
    elif image_url:
        fetched, err = _fetch_image_as_data_url(image_url)
        if not fetched:
            return {"ok": False, "error": err}, 400
        image_data_url = fetched
        m2 = _DATA_URL_RE.match(fetched)
        if m2:
            try:
                raw_img_bytes = base64.b64decode(re.sub(r"\s+", "", m2.group(2)))
            except Exception:
                raw_img_bytes = b""
    else:
        return {"ok": False, "error": "Upload, drop, paste, or pick an image to convert into HTML."}, 400

    # Optional Logo Asset validation (never force external broken URLs)
    allowed_logo_src = ""
    if logo_data_url:
        lm = _DATA_URL_RE.match(logo_data_url)
        if not lm:
            return {"ok": False, "error": "Invalid logo asset image format."}, 400
        lmime = "image/jpeg" if lm.group(1).lower() == "image/jpg" else lm.group(1).lower()
        lb64 = re.sub(r"\s+", "", lm.group(2))
        if len(lb64) * 3 // 4 > _MAX_LOGO_BYTES:
            return {"ok": False, "error": "Logo asset is too large (max 2 MB)."}, 400
        allowed_logo_src = f"data:{lmime};base64,{lb64}"
    elif logo_url:
        ok_u, err_u = _is_safe_public_url(logo_url)
        if not ok_u:
            return {"ok": False, "error": f"Invalid logo URL: {err_u}"}, 400
        allowed_logo_src = logo_url

    img_metrics = _extract_image_metrics(raw_img_bytes, client_meta)

    # Link placeholders (respect user's sending convention OR generic {{CTA_URL}})
    if link_mode == "placeholder":
        cta_href = "{{CTA_URL}}"
        unsub_href = "{{UNSUBSCRIBE_URL}}"
    else:
        cta_href = "https://[redirect]/[click]" if "[click]" in source_html else "https://[redirect]/[url]"
        unsub_href = "https://[redirect]/[unsub]"
    open_pixel = '<img src="https://[redirect]/[open]" width="1" height="1" alt="" style="display:block;border:0;outline:none;width:1px;height:1px;" />'

    metrics_hint_lines = []
    if img_metrics["width"] and img_metrics["height"]:
        metrics_hint_lines.append(
            f"- Image pixel dimensions: {img_metrics['width']}×{img_metrics['height']}px (aspect ratio {img_metrics['aspect_ratio']})."
        )
    if img_metrics["outer_bg"]:
        metrics_hint_lines.append(f"- Measured outer canvas background color: {img_metrics['outer_bg']}.")
    if img_metrics["card_bg"]:
        metrics_hint_lines.append(f"- Measured inner card background color: {img_metrics['card_bg']}.")
    if img_metrics["palette"]:
        metrics_hint_lines.append(f"- Sampled dominant hex colors in image: {', '.join(img_metrics['palette'])}.")
    metrics_hint = "\n".join(metrics_hint_lines)

    # ── Stage 1: Vision Image Analysis, OCR, Design & CTA Extraction ─────────
    analysis_sys = (
        "You are a senior email design analyst and OCR specialist. "
        "Carefully inspect the uploaded email marketing screenshot and extract a precise, structured visual & textual blueprint as JSON.\n"
        "RULES:\n"
        "1. Extract EVERY single piece of readable text verbatim in the EXACT original language — never omit headings, subheadings, labels, bullets, tracking/order codes, disclaimers, or footer lines.\n"
        "2. Measure colors accurately as 6-digit hex codes (#rrggbb), using the sampled pixel palette hints to stay pixel-faithful.\n"
        "3. Detect EVERY CTA button and capture its exact label, background hex color, text hex color, font size (px), font weight, border radius (px), vertical/horizontal padding (px), approx width/height (px), and alignment.\n"
        "4. Identify any dynamic values actually visible in the image (e.g. tracking numbers, order IDs, coupon codes, amounts, dates). NEVER invent details, brand affiliations, sender identities, or tracking codes that are not visibly present in the image.\n"
        "5. Output ONLY valid JSON matching the exact schema below. No markdown explanation."
    )
    analysis_user = (
        "Analyze this email screenshot and output ONLY valid JSON with this schema:\n"
        "{\n"
        '  "detected_language": "English",\n'
        '  "layout_summary": "concise 1-sentence structural summary",\n'
        '  "canvas": {"outer_bg":"#f4f5f7","card_bg":"#ffffff","card_border_color":"#e2e8f0","card_border_width_px":1,"card_border_radius_px":8,"container_width_px":600,"overall_align":"center"},\n'
        '  "palette": {"outer_bg":"#f4f5f7","card_bg":"#ffffff","header_bg":"","header_text":"","primary_accent":"","text_primary":"#111827","text_secondary":"#4b5563","divider_color":"#e5e7eb"},\n'
        '  "logo": {"present":false,"description":"","position":"none","approx_width_px":140,"approx_height_px":40},\n'
        '  "heading": "exact main headline verbatim",\n'
        '  "paragraphs": ["exact body paragraph 1", "exact body paragraph 2"],\n'
        '  "dynamic_values": [{"label":"Tracking Number","value":"exact code if visible","kind":"tracking|order|code|date|amount|other"}],\n'
        '  "cta_buttons": [{"text":"exact button text","bg_color":"#c8102e","text_color":"#ffffff","font_size_px":18,"font_weight":"bold","border_radius_px":6,"padding_v_px":14,"padding_h_px":32,"width_px":240,"height_px":48,"align":"center"}],\n'
        '  "sections": [{"type":"header|hero|card|info_box|list|cta|divider|footer","bg_color":"","text_color":"","align":"left|center|right","padding":"20px 28px","border":"none","font_size_px":15,"items":["exact verbatim text line(s)"]}],\n'
        '  "non_html_elements": ["any complex photo/illustration/logo that may need an image asset"]\n'
        "}\n"
        + (f"\nMeasured image telemetry:\n{metrics_hint}\n" if metrics_hint else "")
    )

    cand_models = list(_VISION_MODELS)
    t_a0 = time.monotonic()
    a_raw, analysis_model, _a_err = _call_omniroute_vision(
        cfg,
        cand_models,
        analysis_sys,
        analysis_user,
        image_data_url,
        temperature=0.1,
        max_tokens=8192,
        timeout=90,
    )
    t_a_ms = int((time.monotonic() - t_a0) * 1000)
    blueprint = _parse_json_object(a_raw) or {}

    # ── Stage 2: High-Fidelity Email-Ready HTML Reconstruction ───────────────
    if style == "minimal_text":
        style_block = (
            "DESIGN MODE — MINIMAL CLEAN TEXT EMAIL:\n"
            "- Build a crisp, lightweight table-based text email (max-width: 600px centered, clean white card, Arial/Helvetica typography).\n"
            "- Preserve ALL extracted text, headings, dynamic values, hierarchy, and exact CTA button colors/labels using clean minimal inline CSS.\n"
        )
    else:
        style_block = (
            "DESIGN MODE — PIXEL-FAITHFUL EMAIL-READY RECREATION:\n"
            "- Recreate the uploaded screenshot as faithfully as possible — preserve its EXACT color palette, outer background, card container, borders, dividers, spacing, typography sizes/weights/alignments, info/tracking callout boxes, badges, icons (clean Unicode symbols where helpful), visual hierarchy, and CTA button geometry.\n"
            "- Do NOT redesign the email, invent new sections, or alter the original copy.\n"
            "- Match container proportions (~600px standard email width, fluid 100% on mobile).\n"
        )

    if allowed_logo_src:
        logo_rule = (
            "LOGO ASSET PROVIDED BY USER:\n"
            "- The user uploaded/provided the original logo asset. Place it in the exact logo position from the screenshot using:\n"
            '  <img src="{{LOGO_ASSET}}" alt="Logo" width="160" style="display:block;border:0;outline:none;text-decoration:none;max-width:100%;height:auto;" />\n'
            "  (Adjust width to match the logo's proportions in the image.) Do NOT recreate the logo as fake text when this logo asset is provided.\n"
            "- Do NOT add any other external <img> tags.\n"
        )
    else:
        logo_rule = (
            "IMAGE / LOGO HANDLING:\n"
            "- Do NOT insert broken or invented third-party <img src=\"https://...\"> URLs.\n"
            "- Do NOT invent misleading third-party brand affiliations or sender identities not present in the uploaded image.\n"
            "- If the image has a simple header/wordmark bar, recreate its clean styled header block faithfully using table cells and email-safe typography.\n"
        )

    gen_sys = (
        "You are an elite email marketing HTML developer who builds bulletproof, pixel-faithful HTML emails that render reliably across Gmail, Outlook (Windows/Mac/Web), Yahoo Mail, and Apple Mail.\n\n"
        + style_block
        + "\nSTRICT EMAIL HTML ENGINEERING RULES:\n"
        "1. Output a complete, self-contained HTML5 document starting with <!DOCTYPE html> and ending with </html>.\n"
        "2. Use 100% TABLE-BASED LAYOUTS: every layout table MUST include role=\"presentation\" border=\"0\" cellpadding=\"0\" cellspacing=\"0\".\n"
        "3. Use INLINE CSS on every element PLUS HTML compatibility attributes: bgcolor=\"#rrggbb\", align=\"left|center|right\", width=\"...\", cellpadding, cellspacing.\n"
        "4. Include ONLY a minimal responsive <style> in <head> for mobile (@media only screen and (max-width: 620px) { .email-container { width:100% !important; } .mobile-pad { padding:16px !important; } .mobile-btn { width:100% !important; } }). NEVER rely on <style> classes for desktop colors, fonts, or layout.\n"
        "5. Use email-safe fonts ONLY: Arial, Helvetica, sans-serif (or Georgia, 'Times New Roman', serif if the image clearly uses serif).\n"
        "6. Build EVERY CTA button as a bulletproof NESTED TABLE button matching the exact background color, text color, font size, font weight, border radius, padding, and alignment from the image:\n"
        '   <table role="presentation" border="0" cellspacing="0" cellpadding="0" align="center">\n'
        '     <tr>\n'
        '       <td bgcolor="#c8102e" align="center" style="background-color:#c8102e;border-radius:6px;">\n'
        f'         <a href="{cta_href}" target="_blank" style="display:inline-block;padding:16px 40px;font-family:Arial,Helvetica,sans-serif;font-size:20px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px;">Button Text</a>\n'
        "       </td>\n"
        "     </tr>\n"
        "   </table>\n"
        f"7. Point EVERY CTA button / primary link to href=\"{cta_href}\" with target=\"_blank\".\n"
        f"8. If the image includes an unsubscribe/opt-out footer (or for clean email compliance), point its unsubscribe link to href=\"{unsub_href}\" in the EXACT same language as the image.\n"
        "9. STRICTLY FORBIDDEN: NO JavaScript (<script>), NO external CSS (<link>), NO display:flex, NO display:grid, NO position:absolute/fixed, NO CSS variables, NO SVG data hacks.\n"
        "10. Preserve EVERY word of text from the image in its EXACT original language. Never omit details, never invent new copy, never hallucinate brand claims or tracking numbers.\n"
        + logo_rule
        + "11. Output ONLY raw HTML code (no markdown commentary before or after)."
    )

    blueprint_json = json.dumps(blueprint, ensure_ascii=False, indent=2) if blueprint else ""
    gen_user_parts = [
        "Recreate the uploaded email screenshot as clean, responsive, email-client-ready HTML following every rule above.",
    ]
    if metrics_hint:
        gen_user_parts.append(f"Measured image telemetry:\n{metrics_hint}")
    if blueprint_json:
        gen_user_parts.append(
            "Verified Visual Analysis & OCR Blueprint (reproduce ALL text, colors, sections, dynamic values, and CTA button specs accurately):\n"
            + blueprint_json[:9000]
        )
    if extra_instruction:
        gen_user_parts.append(f"Additional user instruction: {extra_instruction}")
    gen_user = "\n\n".join(gen_user_parts)

    t_g0 = time.monotonic()
    content, used_model, err = _call_omniroute_vision(
        cfg,
        cand_models,
        gen_sys,
        gen_user,
        image_data_url,
        temperature=0.15,
        max_tokens=16384,
        timeout=140,
    )
    t_g_ms = int((time.monotonic() - t_g0) * 1000)
    if not content:
        return {"ok": False, "error": f"AI Vision HTML generation failed: {err}"}, 502

    # ── Stage 3: Optimize, Sanitize & Validate Email HTML ────────────────────
    vis_lang_src = str(blueprint.get("detected_language") or "").strip()
    html_out, validation = _sanitize_and_optimize_email_html(
        content,
        allowed_logo_src=allowed_logo_src,
        include_open_pixel=include_open_pixel,
        open_pixel_html=open_pixel,
        cta_href=cta_href,
        unsub_href=unsub_href,
        detected_language=vis_lang_src,
    )

    vis = _clean_visible_text(html_out)
    det_lang = vis_lang_src or _heuristic_detect_language(vis)

    # Normalize structured editable elements for the UI's Editable Elements panel
    canvas_bp = blueprint.get("canvas") if isinstance(blueprint.get("canvas"), dict) else {}
    pal_bp = blueprint.get("palette") if isinstance(blueprint.get("palette"), dict) else {}
    raw_ctas = blueprint.get("cta_buttons") if isinstance(blueprint.get("cta_buttons"), list) else []
    cta_buttons: list[dict[str, Any]] = []
    for idx, b in enumerate(raw_ctas):
        if not isinstance(b, dict):
            continue
        b_txt = str(b.get("text") or "").strip()
        if not b_txt:
            continue
        pv = b.get("padding_v_px")
        ph = b.get("padding_h_px")
        pad_str = (
            f"{int(pv)}px {int(ph)}px"
            if isinstance(pv, (int, float)) and isinstance(ph, (int, float))
            else str(b.get("padding") or "14px 32px")
        )
        cta_buttons.append({
            "id": f"cta_{idx + 1}",
            "text": b_txt,
            "url": cta_href,
            "bg_color": _norm_hex(b.get("bg_color"), "#2563eb"),
            "text_color": _norm_hex(b.get("text_color"), "#ffffff"),
            "font_size_px": int(b["font_size_px"]) if isinstance(b.get("font_size_px"), (int, float)) else 16,
            "border_radius_px": int(b["border_radius_px"]) if isinstance(b.get("border_radius_px"), (int, float)) else 6,
            "padding": pad_str,
            "width_px": int(b["width_px"]) if isinstance(b.get("width_px"), (int, float)) else 0,
            "height_px": int(b["height_px"]) if isinstance(b.get("height_px"), (int, float)) else 0,
            "align": str(b.get("align") or "center").lower(),
        })

    raw_dyn = blueprint.get("dynamic_values") if isinstance(blueprint.get("dynamic_values"), list) else []
    dynamic_values = []
    for dv in raw_dyn:
        if not isinstance(dv, dict):
            continue
        val = str(dv.get("value") or "").strip()
        if not val:
            continue
        dynamic_values.append({
            "label": str(dv.get("label") or "Dynamic Value").strip()[:60],
            "value": val[:160],
            "kind": str(dv.get("kind") or "other").strip().lower(),
        })

    raw_paras = blueprint.get("paragraphs") if isinstance(blueprint.get("paragraphs"), list) else []
    paragraphs = [str(p).strip() for p in raw_paras if str(p or "").strip()][:12]
    non_html = [
        str(x).strip()
        for x in (blueprint.get("non_html_elements") if isinstance(blueprint.get("non_html_elements"), list) else [])
        if str(x or "").strip()
    ]

    elements = {
        "outer_bg": _norm_hex(canvas_bp.get("outer_bg") or pal_bp.get("outer_bg") or img_metrics.get("outer_bg"), "#f4f5f7"),
        "card_bg": _norm_hex(canvas_bp.get("card_bg") or pal_bp.get("card_bg") or img_metrics.get("card_bg"), "#ffffff"),
        "heading": str(blueprint.get("heading") or "").strip(),
        "paragraphs": paragraphs,
        "dynamic_values": dynamic_values,
        "cta_buttons": cta_buttons,
        "non_html_elements": non_html,
        "palette": img_metrics.get("palette") or [],
        "logo": blueprint.get("logo") if isinstance(blueprint.get("logo"), dict) else {"present": False},
        "dimensions": {"width": img_metrics["width"], "height": img_metrics["height"]},
        "cta_default_href": cta_href,
    }

    sec_cnt = len(blueprint.get("sections") or []) if isinstance(blueprint.get("sections"), list) else 0
    pipeline_stages = [
        {
            "id": "analyze",
            "label": "Image Analysis",
            "status": "done",
            "detail": (
                f"{img_metrics['width']}×{img_metrics['height']}px"
                + (f" · {len(img_metrics['palette'])} colors" if img_metrics.get("palette") else "")
            ) if img_metrics["width"] else "Image decoded",
        },
        {
            "id": "ocr",
            "label": "OCR & Layout",
            "status": "done" if blueprint else "warn",
            "detail": (
                f"{sec_cnt} section{'s' if sec_cnt != 1 else ''} · {len(cta_buttons)} CTA · {len(dynamic_values)} dynamic"
                if blueprint
                else "Direct single-pass vision fallback"
            ),
            "ms": t_a_ms,
        },
        {
            "id": "generate",
            "label": "Email HTML Build",
            "status": "done",
            "detail": f"{validation['metrics']['table_count']} tables · {validation['metrics']['inline_style_count']} inline styles",
            "ms": t_g_ms,
        },
        {
            "id": "optimize",
            "label": "CSS & Sanitize",
            "status": "done",
            "detail": f"{validation['metrics']['bgcolor_count']} bgcolor attrs · 0 scripts",
        },
        {
            "id": "validate",
            "label": "Compatibility",
            "status": "done" if validation["score"] >= 80 else "warn",
            "detail": f"{validation['score']}/100 ({validation['grade']})",
        },
    ]

    elapsed_ms = int((time.monotonic() - t0) * 1000)
    return {
        "ok": True,
        "html": html_out,
        "model": used_model,
        "analysis_model": analysis_model or used_model,
        "detected_language": det_lang,
        "elapsed_ms": elapsed_ms,
        "pipeline_stages": pipeline_stages,
        "analysis": {
            "layout_summary": str(blueprint.get("layout_summary") or "").strip(),
            "sections_count": sec_cnt,
            "palette": pal_bp,
        },
        "elements": elements,
        "validation": validation,
    }, 200


# ─────────────────────────────────────────────────────────────────────────────
# Language Auto-Detection & Zero-Truncation Slot-Based HTML Translation
# ─────────────────────────────────────────────────────────────────────────────

def _heuristic_detect_language(text: str) -> str:
    """Fast deterministic fallback language guess when text is short or AI unavailable."""
    sample = f" {re.sub(r'[^a-zA-ZÀ-ÖØ-öø-ÿА-Яа-яЁё\u0600-\u06FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]+', ' ', text or '').lower()} "
    if re.search(r"[\u0600-\u06FF]", sample):
        return "Arabic"
    if re.search(r"[\u3040-\u30FF]", sample):
        return "Japanese"
    if re.search(r"[\uAC00-\uD7AF]", sample):
        return "Korean"
    if re.search(r"[\u4E00-\u9FFF]", sample):
        return "Chinese"
    if re.search(r"[а-яё]", sample):
        return "Russian"

    markers = {
        "German": (" und ", " die ", " der ", " das ", " für ", " mit ", " sie ", " ihr ", " jetzt ", " abmelden ", " kostenlos ", " angebot "),
        "Dutch": (" en ", " het ", " van ", " voor ", " uw ", " met ", " een ", " niet ", " nu ", " afmelden ", " gratis ", " aanbieding "),
        "French": (" et ", " les ", " des ", " pour ", " votre ", " vous ", " avec ", " une ", " dans ", " désinscrire ", " gratuit ", " offre "),
        "Spanish": (" y ", " los ", " las ", " para ", " con ", " una ", " por ", " tu ", " ahora ", " baja ", " gratis ", " oferta "),
        "Italian": (" e ", " il ", " la ", " per ", " con ", " una ", " tuo ", " ora ", " gratis ", " offerta ", " disiscriviti "),
        "Portuguese": (" e ", " os ", " as ", " para ", " com ", " uma ", " seu ", " sua ", " agora ", " grátis ", " oferta "),
        "Swedish": (" och ", " för ", " med ", " din ", " ditt ", " till ", " inte ", " avsluta ", " erbjudande ", " nu "),
        "Polish": (" i ", " dla ", " z ", " się ", " na ", " twoje ", " teraz ", " oferta ", " bezpłatnie "),
        "Danish": (" og ", " for ", " med ", " din ", " dit ", " til ", " ikke ", " afmeld ", " tilbud "),
        "Norwegian": (" og ", " for ", " med ", " din ", " ditt ", " til ", " ikke ", " avmeld ", " tilbud "),
        "English": (" the ", " and ", " for ", " your ", " with ", " you ", " this ", " now ", " click ", " unsubscribe ", " offer ", " free "),
    }
    best_lang, best_hits = "English", 0
    for lang, words in markers.items():
        hits = sum(sample.count(w) for w in words)
        if hits > best_hits:
            best_hits = hits
            best_lang = lang
    return best_lang if best_hits > 0 else "Unknown"


def _extract_translation_slots(html_str: str, *, include_unsub: bool = True) -> list[dict[str, Any]]:
    """Extract ALL translatable visible text slots from HTML (preserving tags, styles, links, and [placeholders])."""
    protected: list[tuple[int, int]] = []
    for m in re.finditer(r"<!--[\s\S]*?-->|<style\b[^>]*>[\s\S]*?</style>|<script\b[^>]*>[\s\S]*?</script>", html_str, re.I):
        protected.append((m.start(), m.end()))

    head_m = re.search(r"<head\b[^>]*>([\s\S]*?)</head>", html_str, re.I)
    if head_m:
        tm = re.search(r"<title\b[^>]*>([\s\S]*?)</title>", html_str[head_m.start():head_m.end()], re.I)
        if tm and _HAS_LETTERS_RE.search(_clean_visible_text(tm.group(1))):
            t_start = head_m.start() + tm.start(1)
            t_end = head_m.start() + tm.end(1)
            protected.append((head_m.start(), t_start))
            protected.append((t_end, head_m.end()))
        else:
            protected.append((head_m.start(), head_m.end()))

    def _is_protected(s: int, e: int) -> bool:
        for ps, pe in protected:
            if s < pe and e > ps:
                return True
        return False

    candidates: list[dict[str, Any]] = []
    _ANY_LETTER_RE = re.compile(r"[A-Za-zÀ-ÖØ-öø-ÿА-Яа-яЁё\u0600-\u06FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]{2,}")

    # Pass 1: cohesive inline-only tags
    for m in _COHESIVE_TAG_RE.finditer(html_str):
        tag = m.group(1).lower()
        attrs = m.group(2) or ""
        inner = m.group(3) or ""
        s, e = m.start(3), m.end(3)
        if _is_protected(s, e) or _STRUCTURAL_INNER_RE.search(inner):
            continue
        if tag != "a" and _INLINE_A_RE.search(inner):
            continue
        vis = _clean_visible_text(inner)
        if len(vis) < 2 or not _ANY_LETTER_RE.search(vis):
            continue
        if re.fullmatch(r"(?:\[[a-zA-Z0-9_.:-]+\]|\{\{[^{}]+\}\}|\s)+", vis):
            continue
        if not include_unsub and tag == "a" and (_UNSUB_HREF_OR_TEXT_RE.search(attrs) or _UNSUB_HREF_OR_TEXT_RE.search(vis)):
            protected.append((m.start(), m.end()))
            continue
        lead_ws = inner[: len(inner) - len(inner.lstrip())]
        trail_ws = inner[len(inner.rstrip()):]
        core = inner.strip()
        if not core:
            continue
        # Decode hex/html entities cleanly for AI input while preserving inline tags like <b>, <strong>, <br>
        core_readable = re.sub(
            r"&#(?:x[0-9a-fA-F]+|\d+);",
            lambda em: html_lib.unescape(em.group(0)),
            core,
        )
        candidates.append({
            "start": s,
            "end": e,
            "lead_ws": lead_ws,
            "trail_ws": trail_ws,
            "original": core_readable,
            "raw_original": core,
        })

    # Keep innermost non-overlapping spans
    candidates.sort(key=lambda c: (c["end"] - c["start"], c["start"]))
    chosen: list[dict[str, Any]] = []
    for c in candidates:
        if any(c["start"] < x["end"] and c["end"] > x["start"] for x in chosen):
            continue
        chosen.append(c)

    # Pass 2: bare text nodes outside chosen & protected spans
    occupied = sorted(protected + [(c["start"], c["end"]) for c in chosen])
    for m in re.finditer(r">([^<>]+)<", html_str):
        s, e = m.start(1), m.end(1)
        if any(s < oe and e > os for os, oe in occupied):
            continue
        raw = m.group(1)
        vis = _clean_visible_text(raw)
        if len(vis) < 2 or not _ANY_LETTER_RE.search(vis):
            continue
        if re.fullmatch(r"(?:\[[a-zA-Z0-9_.:-]+\]|\{\{[^{}]+\}\}|\s)+", vis):
            continue
        lead_ws = raw[: len(raw) - len(raw.lstrip())]
        trail_ws = raw[len(raw.rstrip()):]
        core = raw.strip()
        if not core:
            continue
        core_readable = re.sub(
            r"&#(?:x[0-9a-fA-F]+|\d+);",
            lambda em: html_lib.unescape(em.group(0)),
            core,
        )
        chosen.append({
            "start": s,
            "end": e,
            "lead_ws": lead_ws,
            "trail_ws": trail_ws,
            "original": core_readable,
            "raw_original": core,
        })

    chosen.sort(key=lambda c: c["start"])
    return chosen


def run_detect_and_translate(cfg: dict[str, Any], data: dict[str, Any]) -> tuple[dict[str, Any], int]:
    """Auto-detect creative language and optionally translate HTML/text into any target language."""
    t0 = time.monotonic()
    if not cfg.get("api_key"):
        return {"ok": False, "error": "OmniRoute API key is not configured yet in AI settings."}, 400

    action = str(data.get("action") or "translate").strip().lower()
    raw_html = str(data.get("html") or data.get("text") or "")
    target_lang = str(data.get("target_language") or "").strip()[:80]
    tone = str(data.get("tone") or "preserve").strip().lower()
    include_unsub = bool(data.get("include_unsub", True))

    if not raw_html.strip():
        return {"ok": False, "error": "Please enter or load an email creative first."}, 400

    clean_html, _ = strip_hidden_injector_spans(raw_html)
    visible = _clean_visible_text(clean_html)
    if not visible:
        return {"ok": False, "error": "No readable text found in this creative (if it's an image-only email, use Image → HTML first!)."}, 400

    # ── ACTION 1: Fast Auto-Detect Only ──────────────────────────────────────
    if action == "detect":
        sample = visible[:1200]
        sys_p = (
            "Detect the primary human language of the email text below. "
            "Respond ONLY with valid JSON: {\"language\": \"<English name of language>\", \"code\": \"<2-letter ISO code>\", \"confidence\": \"high|medium|low\"}. "
            "No other text."
        )
        content, used_model, _err = _call_omniroute_chat(
            cfg, _DETECT_MODELS, sys_p, sample, temperature=0.0, max_tokens=80, timeout=25
        )
        lang_name = _heuristic_detect_language(sample)
        lang_code = ""
        confidence = "medium"
        if content:
            jm = re.search(r"\{[\s\S]*\}", content)
            if jm:
                try:
                    parsed = json.loads(jm.group(0))
                    if parsed.get("language"):
                        lang_name = str(parsed["language"]).strip()[:60]
                        lang_code = str(parsed.get("code") or "").strip().lower()[:10]
                        confidence = str(parsed.get("confidence") or "high").strip().lower()
                except Exception:
                    pass
        return {
            "ok": True,
            "detected_language": lang_name,
            "language_code": lang_code,
            "confidence": confidence,
            "model": used_model or "heuristic",
            "elapsed_ms": int((time.monotonic() - t0) * 1000),
        }, 200

    # ── ACTION 2: Auto-Detect + Translate ────────────────────────────────────
    if not target_lang:
        return {"ok": False, "error": "Choose or enter a target language to translate into."}, 400

    tone_map = {
        "preserve": "Keep the exact original marketing tone, urgency, and style.",
        "persuasive": "Make the translated copy natural, persuasive, and high-converting for native speakers.",
        "formal": "Use a polite, clean, trustworthy, formal register appropriate for native readers.",
        "friendly": "Use a warm, natural, friendly conversational tone.",
    }
    tone_note = tone_map.get(tone, tone_map["preserve"])

    is_html = bool(re.search(r"<[a-zA-Z][^>]*>", clean_html))
    slots = _extract_translation_slots(clean_html, include_unsub=include_unsub) if is_html else []

    if not slots:
        # Plain text or tiny snippet fallback
        found_tags = sorted(set(re.findall(r"\[[a-zA-Z0-9_.:-]+\]|\{\{[^{}]+\}\}", clean_html)))
        tag_rule = (
            f"Keep EVERY placeholder verbatim: {', '.join(found_tags)}. "
            if found_tags
            else ""
        )
        sys_p = (
            f"You are an expert email marketing translator. Detect the source language and translate the email into {target_lang}.\n"
            f"{tone_note}\n"
            f"{tag_rule}Preserve all HTML markup, URLs, and line breaks if present.\n"
            "Output format (EXACT):\n"
            "DETECTED_LANGUAGE: <source language name in English>\n"
            "===TRANSLATED===\n"
            "<translated text or HTML only>"
        )
        content, used_model, err = _call_omniroute_chat(
            cfg, _TRANSLATE_MODELS, sys_p, clean_html, temperature=0.2, max_tokens=6144, timeout=120
        )
        if not content:
            return {"ok": False, "error": f"AI translation failed: {err}"}, 502
        det_m = re.search(r"DETECTED_LANGUAGE\s*:\s*([^\n]+)", content, re.I)
        detected = det_m.group(1).strip() if det_m else _heuristic_detect_language(visible)
        if "===TRANSLATED===" in content:
            out_txt = _strip_code_fences(content.split("===TRANSLATED===", 1)[1])
        else:
            out_txt = _strip_code_fences(re.sub(r"^DETECTED_LANGUAGE\s*:[^\n]*\n?", "", content, flags=re.I))
        return {
            "ok": True,
            "html": out_txt,
            "detected_language": detected,
            "target_language": target_lang,
            "slots_translated": 1,
            "model": used_model,
            "elapsed_ms": int((time.monotonic() - t0) * 1000),
        }, 200

    # Slot-based translation (handles huge 50KB+ HTML creatives in 2-5s with ZERO truncation!)
    slot_lines = []
    for idx, sl in enumerate(slots, start=1):
        single = re.sub(r"\s*\n\s*", " ", sl["original"]).strip()
        slot_lines.append(f"[{idx}] {single}")
    slots_payload = "\n".join(slot_lines)

    sys_p = (
        f"You are a native-level email marketing translator translating an email creative into {target_lang}.\n"
        f"{tone_note}\n"
        "RULES:\n"
        "1. First output ONE line: DETECTED_LANGUAGE: <source language name in English>\n"
        f"2. Then translate EVERY numbered item [1]..[{len(slots)}] into natural, idiomatic {target_lang}.\n"
        "3. Preserve ANY inline HTML tags inside an item (e.g. <strong>, <b>, <span>, <br>, <em>) in the matching positions.\n"
        "4. NEVER translate, rename, or alter dynamic tags or URLs like [redirect], [url], [click], [open], [unsub], [optout], [fname], [lname], [email], [domain], {{...}}, or https://...\n"
        "5. Keep brand names, product names, and currency/numbers accurate.\n"
        "6. Output EXACTLY the DETECTED_LANGUAGE line followed by [1] ... through [N] ... with no extra commentary."
    )

    # Chunk if extremely many slots (>100) so output never hits token cap
    _nl_ws = re.compile(r"\s*\n\s*")
    translated_map: dict[int, str] = {}
    detected_lang = ""
    used_model = ""
    chunk_size = 100
    for c_off in range(0, len(slots), chunk_size):
        sub_slots = slots[c_off : c_off + chunk_size]
        sub_lines = [
            f"[{i}] {_nl_ws.sub(' ', sl['original']).strip()}"
            for i, sl in enumerate(sub_slots, start=1)
        ]
        user_msg = "\n".join(sub_lines)
        content, u_mod, err = _call_omniroute_chat(
            cfg, _TRANSLATE_MODELS, sys_p, user_msg, temperature=0.2, max_tokens=6144, timeout=120
        )
        if not content:
            return {"ok": False, "error": f"AI translation failed: {err}"}, 502
        used_model = used_model or u_mod
        if not detected_lang:
            dm = re.search(r"DETECTED_LANGUAGE\s*:\s*([^\n]+)", content, re.I)
            if dm:
                detected_lang = dm.group(1).strip()[:60]
        parsed = _parse_numbered_slots(content, len(sub_slots))
        for local_i, val in parsed.items():
            translated_map[c_off + local_i] = val

    if not detected_lang:
        detected_lang = _heuristic_detect_language(visible)

    # Splice translated slots back in reverse offset order (preserves 100% of surrounding HTML!)
    result_html = clean_html
    replaced_count = 0
    for idx in range(len(slots), 0, -1):
        new_val = translated_map.get(idx)
        if not new_val:
            continue
        sl = slots[idx - 1]
        # Verify any [tags] in original slot were preserved; if model dropped one, skip unsafe splice
        orig_tags = re.findall(r"\[[a-zA-Z0-9_.:-]+\]", sl["original"])
        if any(t not in new_val for t in orig_tags):
            continue
        replacement = f"{sl['lead_ws']}{new_val}{sl['trail_ws']}"
        result_html = result_html[: sl["start"]] + replacement + result_html[sl["end"] :]
        replaced_count += 1

    if replaced_count == 0:
        return {"ok": False, "error": "AI returned no parseable translated text slots. Please retry."}, 502

    return {
        "ok": True,
        "html": result_html,
        "detected_language": detected_lang,
        "target_language": target_lang,
        "slots_translated": replaced_count,
        "total_slots": len(slots),
        "model": used_model,
        "elapsed_ms": int((time.monotonic() - t0) * 1000),
    }, 200
