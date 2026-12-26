/* =====================================================================
   Email Tools Modal — Subject Converter, HTML Tag Injector & Homoglyph Mixer
   Integrated Popup Studio for Main App Sending Page
   Exposes window.EmailToolsModal.open({
     target: 'body' | 'subject' | 'from_name',
     label: string,
     initialValue: string,
     context?: { fromName?: string, subject?: string, body?: string },
     undoKey?: string,
     initialTab?: 'tab-converter' | 'tab-injector' | 'tab-entities',
     onApply: (value: string, meta: { tab: string, variant: string, isRfc2047: boolean, applyTarget: string }) => void
   })
   ===================================================================== */
(function () {
  if (window.EmailToolsModal) return;

  const _undoSnapshots = new Map();

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* ---- HTTP-safe clipboard copy (works on plain HTTP & HTTPS) ---- */
  async function copySafe(text) {
    const val = String(text ?? '');
    if (!val || val === '—') return false;
    if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(val);
        return true;
      } catch (_) {
        // fall through to execCommand fallback
      }
    }
    const ta = document.createElement('textarea');
    ta.value = val;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:-9999px;width:2em;height:2em;opacity:0;font-size:16px;';
    document.body.appendChild(ta);
    let ok = false;
    try {
      ta.focus({ preventScroll: true });
      ta.select();
      ta.setSelectionRange(0, val.length);
      ok = document.execCommand('copy');
    } catch (_) {
      ok = false;
    } finally {
      document.body.removeChild(ta);
    }
    return ok;
  }

  /* ---- RFC 2047 Decode + Math Font Normalizer (for re-editing subjects) ---- */
  function looksRfc2047(s) {
    return /=\?[^?]+\?[QBqb]\?[^?]*\?=/.test(String(s || ''));
  }

  function decodeRfc2047(input) {
    const raw = String(input || '');
    if (!looksRfc2047(raw)) return raw;
    const joined = raw.replace(/\?=\s+=\?/g, '?==?');
    return joined.replace(/=\?([^?]+)\?([QBqb])\?([^?]*)\?=/g, (full, _cs, enc, data) => {
      try {
        if (enc.toUpperCase() === 'B') {
          const bin = atob(data);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        }
        const cleaned = data.replace(/_/g, ' ');
        const bytes = [];
        for (let i = 0; i < cleaned.length; i++) {
          if (cleaned[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
            bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            bytes.push(cleaned.charCodeAt(i));
          }
        }
        return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
      } catch (_) {
        return full;
      }
    });
  }

  /* ============================================================
     SHARED HTML / BRACKET / ENTITY PARSING HELPERS
     ============================================================ */
  const SKIP_TAGS = new Set(['script', 'style', 'textarea', 'title']);
  const VOID_TAGS = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
    'link', 'meta', 'param', 'source', 'track', 'wbr',
  ]);
  const ENTITY_RE = /&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});/g;
  const WORD_RE = /[A-Za-z\u00C0-\u024F]+/g;

  function computeBracketMask(text) {
    const mask = new Array(text.length).fill(false);
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '[') { depth++; mask[i] = depth > 0; }
      else if (ch === ']') { mask[i] = depth > 0; depth = Math.max(0, depth - 1); }
      else { mask[i] = depth > 0; }
    }
    // Also protect double-underscore PMTA macros (__Random_uniq, __Server, __IP, etc.) and {{...}}
    const macroRe = /__[A-Za-z0-9_]+|\{\{[^}]*\}\}/g;
    let m;
    while ((m = macroRe.exec(text))) {
      for (let k = m.index; k < m.index + m[0].length; k++) mask[k] = true;
    }
    return mask;
  }

  function computeBracketMaskChars(chars) {
    const mask = new Array(chars.length).fill(false);
    let depth = 0;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (ch === '[') { depth++; mask[i] = depth > 0; }
      else if (ch === ']') { mask[i] = depth > 0; depth = Math.max(0, depth - 1); }
      else { mask[i] = depth > 0; }
    }
    // Protect __Macro tokens and {{...}} tokens on code-point array
    let i = 0;
    while (i < chars.length) {
      if (chars[i] === '_' && chars[i + 1] === '_' && i + 2 < chars.length && /[A-Za-z0-9_]/.test(chars[i + 2])) {
        let j = i + 2;
        while (j < chars.length && /[A-Za-z0-9_]/.test(chars[j])) j++;
        for (let k = i; k < j; k++) mask[k] = true;
        i = j;
      } else if (chars[i] === '{' && chars[i + 1] === '{') {
        let j = i + 2;
        while (j < chars.length && !(chars[j] === '}' && chars[j + 1] === '}')) j++;
        const end = j < chars.length ? j + 2 : chars.length;
        for (let k = i; k < end; k++) mask[k] = true;
        i = end;
      } else {
        i++;
      }
    }
    return mask;
  }

  function tokenizeHtml(html) {
    const tokens = [];
    let i = 0, textStart = 0;

    while (i < html.length) {
      const lt = html.indexOf('<', i);
      if (lt === -1) break;

      const isComment = html.startsWith('<!--', lt);
      const next = html[lt + 1];
      const looksLikeTag = isComment || (next && /[a-zA-Z/!?]/.test(next));
      if (!looksLikeTag) { i = lt + 1; continue; }

      if (lt > textStart) tokens.push({ type: 'text', value: html.slice(textStart, lt) });

      let end;
      if (isComment) {
        const e = html.indexOf('-->', lt + 4);
        end = e === -1 ? html.length : e + 3;
      } else {
        let j = lt + 1, quote = null;
        while (j < html.length) {
          const c = html[j];
          if (quote) { if (c === quote) quote = null; }
          else if (c === '"' || c === "'") quote = c;
          else if (c === '>') break;
          j++;
        }
        end = j < html.length ? j + 1 : html.length;
      }

      tokens.push({ type: 'tag', value: html.slice(lt, end) });
      i = end;
      textStart = end;
    }

    if (textStart < html.length) tokens.push({ type: 'text', value: html.slice(textStart) });
    return tokens;
  }

  function tagInfo(str) {
    const m = /^<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9:_-]*)/.exec(str);
    if (!m) return null;
    return {
      closing: m[1] === '/',
      name: m[2].toLowerCase(),
      selfClosing: /\/\s*>$/.test(str),
    };
  }

  function updateStack(stack, tagStr) {
    const info = tagInfo(tagStr);
    if (!info) return;
    if (info.closing) {
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k] === info.name) { stack.length = k; return; }
      }
    } else if (!info.selfClosing && !VOID_TAGS.has(info.name)) {
      stack.push(info.name);
    }
  }

  /* ============================================================
     APP 1 DATA — EMAIL SUBJECT CONVERTER
     ============================================================ */
  const FONTS = {
    'Normal (plain ASCII)': null,
    'Bold Serif':        { upper: [0x1D400, 0x1D419], lower: [0x1D41A, 0x1D433] },
    'Italic Serif':      { upper: [0x1D434, 0x1D44D], lower: [0x1D44E, 0x1D467], gaps: { 104: 0x210E } },
    'Bold Italic':       { upper: [0x1D468, 0x1D481], lower: [0x1D482, 0x1D49B] },
    'Script':            { upper: [0x1D49C, 0x1D4B5], lower: [0x1D4B6, 0x1D4CF], gaps: { 66: 0x212C, 69: 0x2130, 70: 0x2131, 72: 0x210B, 73: 0x2110, 76: 0x2112, 77: 0x2133, 82: 0x211B, 101: 0x212F, 103: 0x210A, 111: 0x2134 } },
    'Bold Script':       { upper: [0x1D4D0, 0x1D4E9], lower: [0x1D4EA, 0x1D503] },
    'Fraktur':           { upper: [0x1D504, 0x1D51D], lower: [0x1D51E, 0x1D537], gaps: { 67: 0x212D, 72: 0x210C, 73: 0x2111, 82: 0x211C, 90: 0x2128 } },
    'Double-Struck':     { upper: [0x1D538, 0x1D551], lower: [0x1D552, 0x1D56B], gaps: { 67: 0x2102, 72: 0x210D, 78: 0x2115, 80: 0x2119, 81: 0x211A, 82: 0x211D, 90: 0x2124 } },
    'Bold Fraktur':      { upper: [0x1D56C, 0x1D585], lower: [0x1D586, 0x1D59F] },
    'Sans-Serif':        { upper: [0x1D5A0, 0x1D5B9], lower: [0x1D5BA, 0x1D5D3] },
    'Sans-Serif Bold':   { upper: [0x1D5D4, 0x1D5ED], lower: [0x1D5EE, 0x1D607] },
    'Sans-Serif Italic': { upper: [0x1D608, 0x1D621], lower: [0x1D622, 0x1D63B] },
    'Sans Bold Italic':  { upper: [0x1D63C, 0x1D655], lower: [0x1D656, 0x1D66F] },
    'Monospace':         { upper: [0x1D670, 0x1D689], lower: [0x1D68A, 0x1D6A3] },
    'Fullwidth':         { upper: [0xFF21, 0xFF3A],   lower: [0xFF41, 0xFF5A] },
    'Circled':           { upper: [0x24B6, 0x24CF],   lower: [0x24D0, 0x24E9] },
  };

  const FONT_SAMPLES = {
    'Normal (plain ASCII)': 'Aa', 'Bold Serif': '𝐀𝐚', 'Italic Serif': '𝐴𝑎',
    'Bold Italic': '𝑨𝒂', 'Script': '𝒜𝒶', 'Bold Script': '𝓐𝓪',
    'Fraktur': '𝔄𝔞', 'Double-Struck': '𝔸𝕒', 'Bold Fraktur': '𝕬𝖆',
    'Sans-Serif': '𝖠𝖺', 'Sans-Serif Bold': '𝗔𝗮', 'Sans-Serif Italic': '𝘈𝘢',
    'Sans Bold Italic': '𝘼𝙖', 'Monospace': '𝙰𝚊', 'Fullwidth': 'Ａａ', 'Circled': 'Ⓐⓐ',
  };

  function buildFontConverter(fontDef) {
    if (!fontDef) return ch => ch;
    return function (ch) {
      const c = ch.charCodeAt(0);
      if (fontDef.gaps && fontDef.gaps[c] != null) return String.fromCodePoint(fontDef.gaps[c]);
      if (c >= 65 && c <= 90) return String.fromCodePoint(fontDef.upper[0] + (c - 65));
      if (c >= 97 && c <= 122) return String.fromCodePoint(fontDef.lower[0] + (c - 97));
      return ch;
    };
  }

  const REVERSE_STYLED_MAP = (function () {
    const m = new Map();
    Object.values(FONTS).forEach(def => {
      if (!def) return;
      for (let i = 0; i < 26; i++) {
        const up = String.fromCharCode(65 + i);
        const lo = String.fromCharCode(97 + i);
        m.set(def.upper[0] + i, up);
        m.set(def.lower[0] + i, lo);
      }
      if (def.gaps) {
        Object.entries(def.gaps).forEach(([asciiCode, cp]) => {
          m.set(cp, String.fromCharCode(Number(asciiCode)));
        });
      }
    });
    return m;
  })();

  function stripStyledFontsToPlain(str) {
    let out = '';
    for (const ch of String(str || '')) {
      const cp = ch.codePointAt(0);
      if (REVERSE_STYLED_MAP.has(cp)) {
        out += REVERSE_STYLED_MAP.get(cp);
      } else {
        out += ch;
      }
    }
    return out;
  }

  function toQP(str) {
    const bytes = new TextEncoder().encode(str);
    let out = '';
    for (const b of bytes) {
      if (b === 0x20) out += '_';
      else if (b >= 0x21 && b <= 0x7E && b !== 0x3F && b !== 0x3D && b !== 0x5F) out += String.fromCharCode(b);
      else out += '=' + b.toString(16).toUpperCase().padStart(2, '0');
    }
    return out;
  }

  function toB64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  const APP_TAG_SPLIT_RE = /(\[[a-zA-Z0-9_.:-]+\])/g;
  const APP_TAG_EXACT_RE = /^\[[a-zA-Z0-9_.:-]+\]$/;

  function encodeFull(enc, text, protectTags = true) {
    if (!text) return '';
    const raw = String(text);
    const encChunk = (s) => (enc === 'Q' ? `=?UTF-8?Q?${toQP(s)}?=` : `=?UTF-8?B?${toB64(s)}?=`);
    if (!protectTags) return encChunk(raw);
    const parts = raw.split(APP_TAG_SPLIT_RE);
    if (parts.length === 1) return encChunk(raw);
    return parts.map(part => {
      if (!part) return '';
      if (APP_TAG_EXACT_RE.test(part)) return part;
      return encChunk(part);
    }).join('');
  }

  function encodeInterleaved(str, mode, protectTags = true) {
    if (!str) return '';
    const raw = String(str);
    const encodeSeg = (seg) => {
      let res = '', a = '', n = '';
      const fA = () => { if (a) { res += a; a = ''; } };
      const fN = () => {
        if (n) { res += mode === 'Q' ? `=?UTF-8?Q?${toQP(n)}?=` : `=?UTF-8?B?${toB64(n)}?=`; n = ''; }
      };
      for (const ch of seg) {
        if (ch.codePointAt(0) <= 127) { fN(); a += ch; } else { fA(); n += ch; }
      }
      fA();
      fN();
      return res;
    };
    if (!protectTags) return encodeSeg(raw);
    const parts = raw.split(APP_TAG_SPLIT_RE);
    if (parts.length === 1) return encodeSeg(raw);
    return parts.map(part => {
      if (!part) return '';
      if (APP_TAG_EXACT_RE.test(part)) return part;
      return encodeSeg(part);
    }).join('');
  }

  /* ============================================================
     APP 2 DATA — HTML TAG INJECTOR
     ============================================================ */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const TAG_STYLES = [
    { tag: 'font',   style: 'font-size: 1px; color: black; display: none;' },
    { tag: 'font',   style: 'display: none; font-size: 1px;' },
    { tag: 'span',   style: 'display: none; font-size: 1px;' },
    { tag: 'span',   style: 'display: none; color: black; font-size: 1px;' },
    { tag: 'span',   style: 'font-size: 1px; display: none;' },
    { tag: 'b',      style: 'font-size: 1px; color: black; display: none;' },
    { tag: 'b',      style: 'font-size: 1px; display: none;' },
    { tag: 'i',      style: 'display: none; color: black; font-size: 1px;' },
    { tag: 'i',      style: 'display: none; font-size: 1px;' },
    { tag: 'i',      style: 'font-size: 1px; color: black; display: none;' },
    { tag: 'u',      style: 'display: none; color: black; font-size: 1px;' },
    { tag: 'u',      style: 'display: none; font-size: 1px;' },
    { tag: 'u',      style: 'font-size: 1px; display: none;' },
    { tag: 'em',     style: 'font-size: 1px; color: black; display: none;' },
    { tag: 'em',     style: 'display: none; color: black; font-size: 1px;' },
    { tag: 'strong', style: 'font-size: 1px; color: black; display: none;' },
    { tag: 'strong', style: 'font-size: 1px; display: none;' },
    { tag: 'sup',    style: 'display: none; font-size: 1px;' },
    { tag: 'sup',    style: 'font-size: 1px; color: black; display: none;' },
    { tag: 'sub',    style: 'font-size: 1px; display: none;' },
    { tag: 'sub',    style: 'display: none; color: black; font-size: 1px;' },
  ];

  const TI_SAMPLE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Lottery promo</title>
</head>
<body style="margin:0;padding:0;background:#ffffff;">
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
    <tr>
      <td align="center" style="padding:30px 20px;font-family:Arial,Helvetica,sans-serif;color:#333333;">
        <h1 style="font-size:24px;margin:0 0 14px;">15 lines across the top lotteries for just &pound;1</h1>
        <p style="font-size:18px;margin:0 0 10px;">Hello [name], your code is [ua_2_5].</p>
        <p style="font-size:18px;margin:0 0 24px;">Triple the Thrill, Triple the Rewards</p>
        <a href="https://[redirect]/[url]"
           style="display:inline-block;background:#309d7c;color:#ffffff;font-size:20px;
                  padding:14px 34px;border-radius:31px;text-decoration:none;">PLAY NOW</a>
      </td>
    </tr>
  </table>
</body>
</html>`;

  function escapeBasicHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function makeHiddenTag(opts, stats) {
    const tpl = opts.tags[(opts.rnd() * opts.tags.length) | 0];
    const payload = escapeBasicHtml(opts.specificText);
    stats.injections++;
    return '<' + tpl.tag + ' style="' + tpl.style + '">' + payload + '</' + tpl.tag + '>';
  }

  function injectWord(word, opts, stats, bracketMask) {
    const len = word.length;
    if (len < opts.minWord) return word;
    if (opts.rnd() >= opts.density) return word;

    const validPositions = [];
    for (let i = 0; i < len - 1; i++) {
      if (!bracketMask[i + 1]) validPositions.push(i + 1);
    }
    if (validPositions.length === 0) return word;

    let count = 1;
    while (count < opts.maxPerWord && opts.rnd() < opts.density * 0.65) count++;
    count = Math.min(count, validPositions.length);

    const positions = new Set();
    let guard = 0;
    while (positions.size < count && guard++ < 40) {
      positions.add(validPositions[(opts.rnd() * validPositions.length) | 0]);
    }

    let out = '';
    for (let i = 0; i < len; i++) {
      out += word[i];
      if (positions.has(i + 1)) out += makeHiddenTag(opts, stats);
    }
    return out;
  }

  function obfuscateTextNode(text, opts, stats) {
    const bracketMask = computeBracketMask(text);
    let out = '', last = 0, m;
    ENTITY_RE.lastIndex = 0;

    const transform = (segment, baseOffset) => {
      return segment.replace(WORD_RE, (word, offset) => {
        const localMask = bracketMask.slice(baseOffset + offset, baseOffset + offset + word.length);
        return injectWord(word, opts, stats, localMask);
      });
    };

    while ((m = ENTITY_RE.exec(text))) {
      out += transform(text.slice(last, m.index), last) + m[0];
      last = m.index + m[0].length;
    }
    out += transform(text.slice(last), last);
    return out;
  }

  function obfuscateHtml(html, opts, stats) {
    const tokens = tokenizeHtml(html);
    const stack = [];
    let out = '';

    for (const tok of tokens) {
      if (tok.type === 'tag') {
        out += tok.value;
        updateStack(stack, tok.value);
      } else {
        const skip = stack.some(t => SKIP_TAGS.has(t));
        out += skip ? tok.value : obfuscateTextNode(tok.value, opts, stats);
      }
    }
    return out;
  }

  /* ============================================================
     APP 3 DATA — HOMOGLYPH MIXER (CASE-AWARE)
     ============================================================ */
  const HOMOGLYPHS = {
    /* ---------- UPPERCASE ---------- */
    'A': [
      { char: 'Α', code: 0x0391 }, { char: 'А', code: 0x0410 }, { char: 'Ꭺ', code: 0x13AA },
      { char: 'ᗅ', code: 0x15C5 }, { char: 'ꓮ', code: 0xA4EE }, { char: '𝐀', code: 0x1D400 },
      { char: '𝐴', code: 0x1D434 }, { char: '𝖠', code: 0x1D5A0 },
    ],
    'B': [
      { char: 'Β', code: 0x0392 }, { char: 'В', code: 0x0412 }, { char: 'Ᏼ', code: 0x13F4 },
      { char: 'ꓐ', code: 0xA4D0 }, { char: '𝐁', code: 0x1D401 },
    ],
    'C': [
      { char: 'Ϲ', code: 0x03F9 }, { char: 'С', code: 0x0421 }, { char: 'Ꮯ', code: 0x13DF },
      { char: 'ꓚ', code: 0xA4DA }, { char: '𝐂', code: 0x1D402 },
    ],
    'D': [
      { char: 'Ꭰ', code: 0x13A0 }, { char: 'ꓓ', code: 0xA4D3 }, { char: '𝐃', code: 0x1D403 },
    ],
    'E': [
      { char: 'Ε', code: 0x0395 }, { char: 'Е', code: 0x0415 }, { char: 'Ꭼ', code: 0x13AC },
      { char: 'ꓰ', code: 0xA4F0 }, { char: '𝐄', code: 0x1D404 }, { char: '𝐸', code: 0x1D438 },
    ],
    'F': [
      { char: 'ᖴ', code: 0x15B4 }, { char: 'ꓝ', code: 0xA4DD }, { char: '𝐅', code: 0x1D405 },
    ],
    'G': [
      { char: 'Ԍ', code: 0x050C }, { char: 'Ꮐ', code: 0x13C0 }, { char: 'ꓖ', code: 0xA4D6 },
      { char: '𝐆', code: 0x1D406 },
    ],
    'H': [
      { char: 'Η', code: 0x0397 }, { char: 'Н', code: 0x041D }, { char: 'Ꮋ', code: 0x13BB },
      { char: 'ꓧ', code: 0xA4E7 }, { char: '𝐇', code: 0x1D407 },
    ],
    'I': [
      { char: 'Ι', code: 0x0399 }, { char: 'І', code: 0x0406 }, { char: 'Ӏ', code: 0x04C0 },
      { char: 'Ꮖ', code: 0x13C6 }, { char: 'ꓲ', code: 0xA4F2 }, { char: '𝐈', code: 0x1D408 },
    ],
    'J': [
      { char: 'Ј', code: 0x0408 }, { char: 'Ꭻ', code: 0x13AB }, { char: 'ꓙ', code: 0xA4D9 },
      { char: '𝐉', code: 0x1D409 },
    ],
    'K': [
      { char: 'Κ', code: 0x039A }, { char: 'К', code: 0x041A }, { char: 'Ꮶ', code: 0x13E6 },
      { char: 'ꓗ', code: 0xA4D7 }, { char: '𝐊', code: 0x1D40A },
    ],
    'L': [
      { char: 'Ꮮ', code: 0x13DE }, { char: 'ꓡ', code: 0xA4E1 }, { char: '𝐋', code: 0x1D40B },
    ],
    'M': [
      { char: 'Μ', code: 0x039C }, { char: 'М', code: 0x041C }, { char: 'Ꮇ', code: 0x13B7 },
      { char: 'ꓟ', code: 0xA4DF }, { char: '𝐌', code: 0x1D40C }, { char: '𝑀', code: 0x1D440 },
    ],
    'N': [
      { char: 'Ν', code: 0x039D }, { char: 'И', code: 0x0418 }, { char: 'Ꮑ', code: 0x13C1 },
      { char: 'ꓠ', code: 0xA4E0 }, { char: '𝐍', code: 0x1D40D },
    ],
    'O': [
      { char: 'Ο', code: 0x039F }, { char: 'О', code: 0x041E }, { char: 'Օ', code: 0x0555 },
      { char: 'ዐ', code: 0x12D0 }, { char: 'ꓳ', code: 0xA4F3 }, { char: '𝐎', code: 0x1D40E },
      { char: '𝑂', code: 0x1D442 },
    ],
    'P': [
      { char: 'Ρ', code: 0x03A1 }, { char: 'Р', code: 0x0420 }, { char: 'Ꮲ', code: 0x13E2 },
      { char: 'ꓑ', code: 0xA4D1 }, { char: '𝐏', code: 0x1D40F },
    ],
    'Q': [
      { char: 'Ԛ', code: 0x051A }, { char: 'ꓠ', code: 0xA4E0 }, { char: '𝐐', code: 0x1D410 },
    ],
    'R': [
      { char: 'Ꮢ', code: 0x13D2 }, { char: 'ꓣ', code: 0xA4E3 }, { char: '𝐑', code: 0x1D411 },
    ],
    'S': [
      { char: 'Ѕ', code: 0x0405 }, { char: 'Տ', code: 0x054F }, { char: 'Ꮥ', code: 0x13D5 },
      { char: 'ꓢ', code: 0xA4E2 }, { char: '𝐒', code: 0x1D412 },
    ],
    'T': [
      { char: 'Τ', code: 0x03A4 }, { char: 'Т', code: 0x0422 }, { char: 'Ꭲ', code: 0x13A2 },
      { char: 'ꓔ', code: 0xA4D4 }, { char: '𝐓', code: 0x1D413 },
    ],
    'U': [
      { char: 'Ա', code: 0x0531 }, { char: 'ꓴ', code: 0xA4F4 }, { char: '𝐔', code: 0x1D414 },
    ],
    'V': [
      { char: 'Ѵ', code: 0x0474 }, { char: 'Ꮙ', code: 0x13C9 }, { char: 'ꓦ', code: 0xA4E6 },
      { char: '𝐕', code: 0x1D415 },
    ],
    'W': [
      { char: 'Ꮃ', code: 0x13B3 }, { char: 'ꓪ', code: 0xA4EA }, { char: '𝐖', code: 0x1D416 },
    ],
    'X': [
      { char: 'Χ', code: 0x03A7 }, { char: 'Х', code: 0x0425 }, { char: 'Ꮧ', code: 0x13D7 },
      { char: 'ꓫ', code: 0xA4EB }, { char: '𝐗', code: 0x1D417 },
    ],
    'Y': [
      { char: 'Υ', code: 0x03A5 }, { char: 'У', code: 0x0423 }, { char: 'Ꭹ', code: 0x13A9 },
      { char: 'ꓬ', code: 0xA4EC }, { char: '𝐘', code: 0x1D418 },
    ],
    'Z': [
      { char: 'Ζ', code: 0x0396 }, { char: 'Ꮓ', code: 0x13C3 }, { char: 'ꓜ', code: 0xA4DC },
      { char: '𝐙', code: 0x1D419 },
    ],

    /* ---------- LOWERCASE ---------- */
    'a': [
      { char: 'α', code: 0x03B1 }, { char: 'а', code: 0x0430 }, { char: 'ꭒ', code: 0xAB52 },
      { char: '𝐚', code: 0x1D41A },
    ],
    'b': [
      { char: 'Ь', code: 0x044C }, { char: 'ƅ', code: 0x0185 }, { char: '𝐛', code: 0x1D41B },
    ],
    'c': [
      { char: 'ϲ', code: 0x03F2 }, { char: 'с', code: 0x0441 }, { char: 'ᴄ', code: 0x1D04 },
      { char: '𝐜', code: 0x1D41C },
    ],
    'd': [
      { char: 'ԁ', code: 0x0501 }, { char: 'Ꮷ', code: 0x13E7 }, { char: '𝐝', code: 0x1D41D },
    ],
    'e': [
      { char: 'ε', code: 0x03B5 }, { char: 'е', code: 0x0435 }, { char: 'ҽ', code: 0x04BD },
      { char: '𝐞', code: 0x1D41E },
    ],
    'f': [
      { char: 'ꬵ', code: 0xAB35 }, { char: '𝐟', code: 0x1D41F },
    ],
    'g': [
      { char: 'ց', code: 0x0581 }, { char: 'ɡ', code: 0x0261 }, { char: '𝐠', code: 0x1D420 },
    ],
    'h': [
      { char: 'һ', code: 0x04BB }, { char: '𝐡', code: 0x1D421 },
    ],
    'i': [
      { char: 'ι', code: 0x03B9 }, { char: 'і', code: 0x0456 }, { char: 'ɩ', code: 0x0269 },
      { char: '𝐢', code: 0x1D422 },
    ],
    'j': [
      { char: 'ϳ', code: 0x03F3 }, { char: 'ј', code: 0x0458 }, { char: '𝐣', code: 0x1D423 },
    ],
    'k': [
      { char: 'κ', code: 0x03BA }, { char: 'к', code: 0x043A }, { char: '𝐤', code: 0x1D424 },
    ],
    'l': [
      { char: 'ӏ', code: 0x04CF }, { char: 'ⅼ', code: 0x217C }, { char: '𝐥', code: 0x1D425 },
    ],
    'm': [
      { char: 'μ', code: 0x03BC }, { char: 'м', code: 0x043C }, { char: '𝐦', code: 0x1D426 },
    ],
    'n': [
      { char: 'η', code: 0x03B7 }, { char: 'п', code: 0x043F }, { char: '𝐧', code: 0x1D427 },
    ],
    'o': [
      { char: 'ο', code: 0x03BF }, { char: 'о', code: 0x043E }, { char: 'օ', code: 0x0585 },
      { char: 'ዐ', code: 0x12D0 }, { char: '𝐨', code: 0x1D428 },
    ],
    'p': [
      { char: 'ρ', code: 0x03C1 }, { char: 'р', code: 0x0440 }, { char: '𝐩', code: 0x1D429 },
    ],
    'q': [
      { char: 'ԛ', code: 0x051B }, { char: '𝐪', code: 0x1D42A },
    ],
    'r': [
      { char: 'г', code: 0x0433 }, { char: '𝐫', code: 0x1D42B },
    ],
    's': [
      { char: 'ѕ', code: 0x0455 }, { char: 'ꜱ', code: 0xA731 }, { char: '𝐬', code: 0x1D42C },
    ],
    't': [
      { char: 'τ', code: 0x03C4 }, { char: 'т', code: 0x0442 }, { char: '𝐭', code: 0x1D42D },
    ],
    'u': [
      { char: 'υ', code: 0x03C5 }, { char: 'ц', code: 0x0446 }, { char: '𝐮', code: 0x1D42E },
    ],
    'v': [
      { char: 'ν', code: 0x03BD }, { char: 'ѵ', code: 0x0475 }, { char: '𝐯', code: 0x1D42F },
    ],
    'w': [
      { char: 'ԝ', code: 0x051D }, { char: '𝐰', code: 0x1D430 },
    ],
    'x': [
      { char: 'χ', code: 0x03C7 }, { char: 'х', code: 0x0445 }, { char: '𝐱', code: 0x1D431 },
    ],
    'y': [
      { char: 'γ', code: 0x03B3 }, { char: 'у', code: 0x0443 }, { char: '𝐲', code: 0x1D432 },
    ],
    'z': [
      { char: 'ᴢ', code: 0x1D22 }, { char: '𝐳', code: 0x1D433 },
    ],
  };

  const HM_EXAMPLES = [
    { orig: 'M', repl: 'М', code: 1052, label: 'Cyrillic Capital Em' },
    { orig: 'm', repl: 'м', code: 1084, label: 'Cyrillic Small Em' },
    { orig: 'E', repl: 'Ε', code: 917,  label: 'Greek Capital Epsilon' },
    { orig: 'e', repl: 'ε', code: 949,  label: 'Greek Small Epsilon' },
    { orig: 'A', repl: 'Α', code: 913,  label: 'Greek Capital Alpha' },
    { orig: 'a', repl: 'α', code: 945,  label: 'Greek Small Alpha' },
    { orig: 'O', repl: 'О', code: 1054, label: 'Cyrillic Capital O' },
    { orig: 'o', repl: 'о', code: 1086, label: 'Cyrillic Small O' },
    { orig: 'C', repl: 'С', code: 1057, label: 'Cyrillic Capital Es' },
    { orig: 'c', repl: 'с', code: 1089, label: 'Cyrillic Small Es' },
    { orig: 'H', repl: 'Н', code: 1053, label: 'Cyrillic Capital En' },
    { orig: 'P', repl: 'Р', code: 1056, label: 'Cyrillic Capital Er' },
  ];

  function pickHomoglyph(ch, mode) {
    const list = HOMOGLYPHS[ch];
    if (!list || list.length === 0) return null;
    const entry = list[Math.floor(Math.random() * list.length)];
    const entity = mode === 'hex'
      ? `&#x${entry.code.toString(16).toUpperCase()};`
      : `&#${entry.code};`;
    return { entity, char: entry.char };
  }

  function convertHomoglyphSegment(segment, density, mode, protectBrackets) {
    const chars = [...segment];
    const mask = protectBrackets ? computeBracketMaskChars(chars) : null;
    let entityOut = '';
    let unicodeOut = '';
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if ((!mask || !mask[i]) && HOMOGLYPHS[ch] && Math.random() < density) {
        const picked = pickHomoglyph(ch, mode);
        if (picked) {
          entityOut += picked.entity;
          unicodeOut += picked.char;
          continue;
        }
      }
      entityOut += ch;
      unicodeOut += ch;
    }
    return { entityOut, unicodeOut };
  }

  function convertHomoglyphTextNode(text, density, mode, protectBrackets) {
    let entityOut = '', unicodeOut = '', last = 0, m;
    ENTITY_RE.lastIndex = 0;
    while ((m = ENTITY_RE.exec(text))) {
      const seg = convertHomoglyphSegment(text.slice(last, m.index), density, mode, protectBrackets);
      entityOut += seg.entityOut + m[0];
      unicodeOut += seg.unicodeOut + m[0];
      last = m.index + m[0].length;
    }
    const tail = convertHomoglyphSegment(text.slice(last), density, mode, protectBrackets);
    entityOut += tail.entityOut;
    unicodeOut += tail.unicodeOut;
    return { entityOut, unicodeOut };
  }

  function convertHomoglyphs(input, density, mode, skipHtmlAndTags) {
    if (!input) return { entityOut: '', unicodeOut: '' };
    if (!skipHtmlAndTags) {
      return convertHomoglyphSegment(input, density, mode, false);
    }
    const tokens = tokenizeHtml(input);
    const stack = [];
    let entityOut = '';
    let unicodeOut = '';
    for (const tok of tokens) {
      if (tok.type === 'tag') {
        entityOut += tok.value;
        unicodeOut += tok.value;
        updateStack(stack, tok.value);
      } else {
        const skip = stack.some(t => SKIP_TAGS.has(t));
        if (skip) {
          entityOut += tok.value;
          unicodeOut += tok.value;
        } else {
          const r = convertHomoglyphTextNode(tok.value, density, mode, true);
          entityOut += r.entityOut;
          unicodeOut += r.unicodeOut;
        }
      }
    }
    return { entityOut, unicodeOut };
  }

  /* ============================================================
     MODAL SINGLETON & UI STATE
     ============================================================ */
  let _overlay = null;
  let _session = null;
  let _activeTab = 'tab-converter';
  let _headerTarget = 'subject'; // 'subject' | 'from_name'
  let _selectedEcId = 'ec-qpMix';
  let _selectedMultiFonts = ['Bold Serif'];
  let _ecAutoRandom = false;
  let _ecAutoTimer = null;
  let _hmLastEntity = '';
  let _hmLastUnicode = '';
  let _airTarget = 'body';
  let _airMode = 'convincing';
  let _airLastHtml = '';
  let _airScope = 'copy';
  let _airLastSelectedText = '';
  let _airBusy = false;
  let _toastTimer = null;

  const EC_VARIANTS = {
    'ec-plain':      { label: 'Original (ASCII)',             rfc: false },
    'ec-mixed':      { label: 'Mixed Font Variant',           rfc: false },
    'ec-qp':         { label: 'Full Quoted-Printable',        rfc: true  },
    'ec-b64':        { label: 'Full Base64',                  rfc: true  },
    'ec-qpMix':      { label: 'ASCII + Quoted-Printable',     rfc: true  },
    'ec-b64Mix':     { label: 'ASCII + Base64',               rfc: true  },
    'ec-qpFullMix':  { label: 'Full Quoted-Printable (mixed)', rfc: true },
    'ec-b64FullMix': { label: 'Full Base64 (mixed)',          rfc: true  },
    'ec-allFont':    { label: 'All-Font Preview',             rfc: false },
    'ec-qpAllFont':  { label: 'Full Quoted-Printable (all font)', rfc: true },
    'ec-b64AllFont': { label: 'Full Base64 (all font)',       rfc: true  },
  };

  function ecRowHtml(id, title, isMixedPreview) {
    return `
      <div class="ec-item-wrap" data-ec-wrap="${id}">
        <div class="ec-output-row">
          <h3>${escHtml(title)} <span class="ec-sel-badge">Selected</span></h3>
          <div class="ec-btn-group">
            <button type="button" class="ec-btn-small" data-ec-copy="${id}">Copy</button>
            <button type="button" class="etm-apply-inline" data-ec-apply="${id}">✓ Apply</button>
          </div>
        </div>
        <div class="ec-output${isMixedPreview ? ' mixed' : ''}" id="${id}">—</div>
      </div>
    `;
  }

  function ensureModalDom() {
    if (_overlay) return _overlay;
    const div = document.createElement('div');
    div.className = 'etm-overlay';
    div.id = 'etm-studio-overlay';
    div.hidden = true;

    div.innerHTML = `
      <div class="etm-modal" role="dialog" aria-modal="true" aria-labelledby="etm-title-txt">
        <!-- TOPBAR -->
        <header class="etm-topbar">
          <div class="etm-brand">
            <div class="etm-logo">📧</div>
            <div>
              <div class="etm-title-row">
                <h2 id="etm-title-txt">Email Tools</h2>
                <span class="etm-target-pill" id="etm-target-pill">Target: Subject</span>
              </div>
              <p>Subject converter (tag-safe) + HTML tag injector + Homoglyph Mixer + AI Rephraser</p>
            </div>
          </div>

          <div class="etm-tabs" role="tablist">
            <button type="button" class="etm-tab-btn active" data-etm-tab="tab-converter">📝 Subject Converter</button>
            <button type="button" class="etm-tab-btn" data-etm-tab="tab-injector">⚡ Tag Injector</button>
            <button type="button" class="etm-tab-btn" data-etm-tab="tab-entities">🔤 Homoglyph Mixer</button>
            <button type="button" class="etm-tab-btn" data-etm-tab="tab-ai-rephrase">✨ AI Rephraser</button>
          </div>

          <div class="etm-hdr-actions">
            <button type="button" class="etm-util-btn sm" id="etm-undo-btn" hidden title="Restore previous value before last Apply">↺ Undo Last Apply</button>
            <button type="button" class="etm-close-btn" id="etm-close-btn" title="Close (Esc)">&times;</button>
          </div>
        </header>

        <!-- BODY -->
        <div class="etm-scroll-body">

          <!-- ============================================================
               TAB 1 — EMAIL SUBJECT CONVERTER
               ============================================================ -->
          <div id="etm-tab-converter" class="etm-tab-panel active">
            <div class="ec-container">
              <h1>📧 Email Subject Converter — Multi-Font</h1>
              <p class="subtitle">Combine plain ASCII with Unicode math-font characters, then export as RFC 2047 Quoted-Printable or Base64.</p>

              <!-- INPUT CARD -->
              <div class="ec-card">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:7px;">
                  <label class="ec-lbl" for="ec-input" id="ec-input-label" style="margin:0;">Your Subject</label>
                  <div style="display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap;">
                    <span style="font-size:11px;color:#8b96a5;">Apply Target:</span>
                    <button type="button" class="etm-util-btn sm active-pill" data-ec-target="subject">Subject</button>
                    <button type="button" class="etm-util-btn sm" data-ec-target="from_name">FromName</button>
                    <button type="button" class="etm-util-btn sm" id="ec-reset-plain" title="Decode RFC 2047 &amp; strip styled fonts back to plain ASCII">↺ Plain ASCII</button>
                  </div>
                </div>
                <textarea id="ec-input" placeholder="e.g. Customer Care"></textarea>

                <div class="ec-grid-2" style="margin-top:14px">
                  <div>
                    <label class="ec-lbl" for="ec-fontSelect">Font Style (single mode)</label>
                    <select id="ec-fontSelect"></select>
                    <div class="ec-font-preview" id="ec-fontPreview">—</div>
                  </div>
                  <div>
                    <label class="ec-lbl" for="ec-density">Mix Density</label>
                    <div class="ec-density-wrap">
                      <span>ASCII</span>
                      <input type="range" id="ec-density" min="0" max="100" value="60">
                      <span>Font</span>
                      <span id="ec-densityVal" style="min-width:38px;text-align:right;color:#c4b5fd">60%</span>
                    </div>
                    <div class="ec-hint">Controls how many letters get converted to font. 0% = all ASCII, 100% = all font.</div>
                  </div>
                </div>

                <div class="ec-toggles-bar">
                  <div class="ec-toggle-wrap">
                    <label class="ec-toggle">
                      <input type="checkbox" id="ec-multiToggle">
                      <span class="ec-slider"></span>
                    </label>
                    <span class="ec-toggle-label">Multi-Font Mode</span>
                    <span class="ec-hint" style="margin:0">— pick multiple fonts; each styled letter randomly gets one</span>
                  </div>

                  <div class="ec-toggle-wrap">
                    <label class="ec-toggle">
                      <input type="checkbox" id="ec-protectTags" checked>
                      <span class="ec-slider"></span>
                    </label>
                    <span class="ec-toggle-label">Protect [tags]</span>
                    <span class="ec-hint" style="margin:0">— keep <code>[first_name]</code> etc. plain</span>
                  </div>
                </div>

                <div class="ec-multi-panel" id="ec-multiPanel">
                  <label class="ec-lbl">Select Fonts to Mix</label>
                  <div class="ec-chip-grid" id="ec-chipGrid"></div>
                  <div class="ec-font-preview" id="ec-multiPreview" style="margin-top:10px">—</div>
                </div>

                <div class="ec-row">
                  <button type="button" class="ec-btn-primary" id="ec-btn-convert">Convert</button>
                  <button type="button" class="ec-btn-small" id="ec-btn-reroll">🎲 Re-roll mix</button>
                  <button type="button" class="ec-btn-small" id="ec-btn-auto">🔀 <span id="ec-autoLabel">Enable auto-random</span></button>
                </div>
              </div>

              <!-- SECTION 1 -->
              <div class="ec-card">
                <div class="ec-section-title">1. Plain Text &amp; Font Preview</div>
                ${ecRowHtml('ec-plain', 'Original (ASCII)', false)}
                ${ecRowHtml('ec-mixed', 'Mixed Font Variant', true)}
              </div>

              <!-- SECTION 2 -->
              <div class="ec-card">
                <div class="ec-section-title">2. Fully Encoded — Plain Input</div>
                <p class="ec-hint" style="margin:0 0 12px;color:#a1a1aa">The original ASCII subject wrapped entirely in a single RFC 2047 encoded word.</p>
                ${ecRowHtml('ec-qp', 'Full Quoted-Printable', false)}
                ${ecRowHtml('ec-b64', 'Full Base64', false)}
              </div>

              <!-- SECTION 3 -->
              <div class="ec-card ec-hl-purple">
                <div class="ec-section-title">3. Interleaved: ASCII + Encoded (Mixed Font)</div>
                <p class="ec-hint" style="margin:0 0 12px;color:#a1a1aa">💡 Standard ASCII characters (and <code>[tags]</code>) stay plain; only the font-styled characters are wrapped in RFC 2047 encoded words.</p>
                ${ecRowHtml('ec-qpMix', 'ASCII + Quoted-Printable', false)}
                ${ecRowHtml('ec-b64Mix', 'ASCII + Base64', false)}
              </div>

              <!-- SECTION 4 -->
              <div class="ec-card ec-hl-blue">
                <div class="ec-section-title">4. Fully Encoded — Mixed Font Input</div>
                <p class="ec-hint" style="margin:0 0 12px;color:#a1a1aa">💡 The entire mixed-font subject (ASCII + styled characters) wrapped in a single RFC 2047 encoded word.</p>
                ${ecRowHtml('ec-qpFullMix', 'Full Quoted-Printable (mixed)', false)}
                ${ecRowHtml('ec-b64FullMix', 'Full Base64 (mixed)', false)}
              </div>

              <!-- SECTION 5 -->
              <div class="ec-card ec-hl-green">
                <div class="ec-section-title">5. Fully Font-Styled &amp; Encoded (100% Font)</div>
                <p class="ec-hint" style="margin:0 0 12px;color:#a1a1aa">💡 Every letter is converted to font characters (ignores density slider). If multi-font mode is on, fonts are randomly distributed across letters. Then the entire result is encoded.</p>
                ${ecRowHtml('ec-allFont', 'All-Font Preview', true)}
                ${ecRowHtml('ec-qpAllFont', 'Full Quoted-Printable (all font)', false)}
                ${ecRowHtml('ec-b64AllFont', 'Full Base64 (all font)', false)}
              </div>
            </div>
          </div>

          <!-- ============================================================
               TAB 2 — HTML TAG INJECTOR
               ============================================================ -->
          <div id="etm-tab-injector" class="etm-tab-panel">
            <div class="ti-layout">
              <aside class="ti-sidebar">
                <div class="ti-card">
                  <h2>Injection</h2>
                  <div class="ti-opt">
                    <label class="ti-opt-label" for="ti-density">Density <output id="ti-densityVal">35%</output></label>
                    <input class="ti-ctrl" type="range" id="ti-density" min="0" max="100" value="35">
                    <p class="ti-hint">Chance a given word receives at least one hidden character.</p>
                  </div>
                  <div class="ti-opt">
                    <label class="ti-opt-label" for="ti-specificText">Specific injected text</label>
                    <input class="ti-ctrl" type="text" id="ti-specificText" value="[ua_2_5]" placeholder="e.g. [ua_2_5]">
                    <p class="ti-hint">Inserted verbatim between letters. <strong>Never</strong> injected inside <code>[…]</code> brackets like <code>[name]</code> or <code>[url]</code>.</p>
                  </div>
                  <div class="ti-opt">
                    <label class="ti-opt-label" for="ti-maxPerWord">Max hidden chars / word</label>
                    <input class="ti-ctrl" type="number" id="ti-maxPerWord" min="1" max="6" value="2">
                  </div>
                  <div class="ti-opt">
                    <label class="ti-opt-label" for="ti-minWord">Min word length</label>
                    <input class="ti-ctrl" type="number" id="ti-minWord" min="2" max="12" value="3">
                    <p class="ti-hint">Words shorter than this are left untouched.</p>
                  </div>
                </div>

                <div class="ti-card">
                  <h2>Wrapper tags</h2>
                  <div class="ti-chips" id="ti-chips">
                    <label class="ti-chip is-checked"><input class="ti-tagchk ti-ctrl" type="checkbox" value="font" checked>&lt;font&gt;</label>
                    <label class="ti-chip is-checked"><input class="ti-tagchk ti-ctrl" type="checkbox" value="span" checked>&lt;span&gt;</label>
                    <label class="ti-chip is-checked"><input class="ti-tagchk ti-ctrl" type="checkbox" value="b" checked>&lt;b&gt;</label>
                    <label class="ti-chip is-checked"><input class="ti-tagchk ti-ctrl" type="checkbox" value="i" checked>&lt;i&gt;</label>
                    <label class="ti-chip is-checked"><input class="ti-tagchk ti-ctrl" type="checkbox" value="u" checked>&lt;u&gt;</label>
                    <label class="ti-chip is-checked"><input class="ti-tagchk ti-ctrl" type="checkbox" value="em" checked>&lt;em&gt;</label>
                    <label class="ti-chip is-checked"><input class="ti-tagchk ti-ctrl" type="checkbox" value="strong" checked>&lt;strong&gt;</label>
                    <label class="ti-chip is-checked"><input class="ti-tagchk ti-ctrl" type="checkbox" value="sup" checked>&lt;sup&gt;</label>
                    <label class="ti-chip is-checked"><input class="ti-tagchk ti-ctrl" type="checkbox" value="sub" checked>&lt;sub&gt;</label>
                  </div>
                  <p class="ti-hint">Each injection is wrapped with <code>display:none;font-size:1px</code> so it never shows.</p>
                </div>

                <div class="ti-card">
                  <h2>Randomness</h2>
                  <div class="ti-opt">
                    <label class="ti-opt-label" for="ti-seed">Seed</label>
                    <div class="ti-row">
                      <input class="ti-ctrl" type="number" id="ti-seed" min="1" max="999999999" value="1337">
                      <button class="etm-util-btn sm" id="ti-btnSeed" type="button" title="Randomize seed">🎲</button>
                    </div>
                    <p class="ti-hint">Same seed + same input = same output.</p>
                  </div>
                </div>

                <div class="ti-card">
                  <h2>Notes</h2>
                  <p class="ti-hint" style="margin:0">
                    Text inside <code>&lt;script&gt;</code>, <code>&lt;style&gt;</code>,
                    <code>&lt;textarea&gt;</code> and <code>&lt;title&gt;</code> is skipped.
                    Attributes are never modified. Existing HTML entities are preserved.
                    Text inside <code>[…]</code> brackets (like <code>[name]</code>, <code>[redirect]</code>, <code>[url]</code>) is also skipped.
                  </p>
                </div>
              </aside>

              <div class="ti-content">
                <div class="ti-panes">
                  <div class="ti-pane">
                    <div class="ti-pane-head">
                      <span>Input HTML</span>
                      <span class="ti-tools">
                        <span class="ti-meta" id="ti-inStats">0 chars</span>
                        <button type="button" class="etm-util-btn sm" id="ti-btnSample" title="Load sample HTML template">Sample</button>
                      </span>
                    </div>
                    <textarea id="ti-input" spellcheck="false" placeholder="Paste your Email Body HTML here…"></textarea>
                  </div>

                  <div class="ti-pane">
                    <div class="ti-pane-head">
                      <span>Obfuscated HTML</span>
                      <span class="ti-tools">
                        <span class="ti-meta" id="ti-outStats">0 chars</span>
                        <button type="button" class="etm-util-btn sm" id="ti-btnCopy">Copy</button>
                        <button type="button" class="etm-util-btn sm" id="ti-btnDownload">Download</button>
                        <button type="button" class="etm-util-btn sm" id="ti-btnToHomoglyph" title="Send obfuscated HTML into Homoglyph Mixer">🔤 → Homoglyph</button>
                        <button type="button" class="etm-apply-inline" id="ti-btnApply">✓ Apply</button>
                      </span>
                    </div>
                    <textarea id="ti-output" class="ti-output" spellcheck="false" readonly placeholder="Output appears here…"></textarea>
                  </div>
                </div>

                <div class="ti-pane">
                  <div class="ti-pane-head">
                    <span>Preview (rendered)</span>
                    <span class="ti-tools">
                      <span class="ti-meta" id="ti-previewStats">—</span>
                      <button type="button" class="etm-util-btn sm" id="ti-btnPreview">Refresh</button>
                    </span>
                  </div>
                  <iframe id="ti-preview" class="ti-preview" sandbox="" title="Tag Injector Preview"></iframe>
                </div>
              </div>
            </div>
          </div>

          <!-- ============================================================
               TAB 3 — HOMOGLYPH MIXER
               ============================================================ -->
          <div id="etm-tab-entities" class="etm-tab-panel">
            <div class="hm-container">
              <h1>🔤 Homoglyph Mixer</h1>
              <p class="subtitle">Replace characters with visually identical but numerically different HTML entities — respecting case. For example, <code>M</code> → <code>&amp;#1052;</code> (Cyrillic capital Em) or <code>m</code> → <code>&amp;#1084;</code> (Cyrillic small Em). <code>E</code> → <code>&amp;#917;</code> (Greek capital Epsilon), <code>e</code> → <code>&amp;#949;</code> (Greek small Epsilon).</p>

              <!-- INPUT CARD -->
              <div class="hm-card">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:7px;">
                  <label class="hm-lbl" for="hm-input" style="margin:0;">Your Text / HTML</label>
                  <div style="display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap;">
                    <span style="font-size:11px;color:#8b96a5;">Load from:</span>
                    <button type="button" class="etm-util-btn sm" id="hm-load-body">Email Body</button>
                    <button type="button" class="etm-util-btn sm" id="hm-load-injector">Tag Injector Out</button>
                    <button type="button" class="etm-util-btn sm" id="hm-load-subj">Subject</button>
                  </div>
                </div>
                <textarea id="hm-input" spellcheck="false" placeholder="Paste plain text or full Email Body HTML…"></textarea>

                <div class="hm-grid-2" style="margin-top:14px">
                  <div>
                    <label class="hm-lbl" for="hm-density">Homoglyph Density</label>
                    <div class="hm-density-wrap">
                      <span>Plain</span>
                      <input type="range" id="hm-density" min="0" max="100" value="60">
                      <span>Homoglyph</span>
                      <span id="hm-densityVal" style="min-width:38px;text-align:right;color:#c4b5fd">60%</span>
                    </div>
                    <div class="hm-hint">Controls how many characters get replaced. 0% = all plain, 100% = all replaced (where available).</div>
                  </div>
                  <div>
                    <label class="hm-lbl" for="hm-entityMode">Entity Output Mode</label>
                    <select id="hm-entityMode">
                      <option value="decimal">Decimal (&amp;#1052;)</option>
                      <option value="hex">Hexadecimal (&amp;#x41C;)</option>
                    </select>
                    <div class="hm-hint">Choose how the homoglyph character is encoded in the output.</div>
                  </div>
                </div>

                <div class="ec-toggles-bar" style="margin-top:14px">
                  <div class="ec-toggle-wrap">
                    <label class="ec-toggle">
                      <input type="checkbox" id="hm-skipHtml" checked>
                      <span class="ec-slider"></span>
                    </label>
                    <span class="ec-toggle-label">Preserve HTML &lt;tags&gt;, &amp;entities; &amp; [brackets]</span>
                    <span class="ec-hint" style="margin:0">— safe for full HTML Email Bodies &amp; <code>[redirect]</code> / <code>[url]</code> links</span>
                  </div>
                </div>

                <div class="ec-row" style="margin-top:16px">
                  <button type="button" class="ec-btn-primary" id="hm-btn-convert">Convert</button>
                  <button type="button" class="ec-btn-small" id="hm-btn-reroll">🎲 Re-roll mix</button>
                  <button type="button" class="ec-btn-small" id="hm-btn-all">Convert All (100%)</button>
                </div>
              </div>

              <!-- OUTPUT CARD -->
              <div class="hm-card hm-hl-purple">
                <div class="hm-section-title">Converted Text (Homoglyph Entities — Ideal for HTML Email Body)</div>
                <div class="hm-output-row">
                  <h3>Entity Output</h3>
                  <div class="ec-btn-group">
                    <button type="button" class="ec-btn-small" id="hm-copy-entity">Copy</button>
                    <button type="button" class="etm-apply-inline" id="hm-apply-body">✓ Apply to Email Body</button>
                  </div>
                </div>
                <div class="hm-output" id="hm-entityOutput">—</div>

                <div class="hm-section-title" style="margin-top:18px">Rendered Preview</div>
                <div class="hm-output-row">
                  <h3>Visual Preview (should look identical)</h3>
                  <div class="ec-btn-group">
                    <button type="button" class="ec-btn-small" id="hm-copy-unicode">Copy Unicode</button>
                    <button type="button" class="etm-apply-inline" id="hm-apply-unicode" title="Apply rendered Unicode homoglyphs to Subject / FromName">✓ Apply Unicode to Header</button>
                  </div>
                </div>
                <div class="hm-output preview" id="hm-visualPreview">—</div>
                <iframe id="hm-previewFrame" class="hm-preview-frame" sandbox="" title="Homoglyph HTML Preview" hidden></iframe>

                <div class="hm-section-title" style="margin-top:18px">Homoglyph Reference (Examples)</div>
                <div class="hm-entity-grid" id="hm-entityGrid"></div>
              </div>
            </div>
          </div>


          <!-- ============================================================
               TAB 4 — AI REPHRASER (BODY, SUBJECT & FROM NAME)
               ============================================================ -->
          <div id="etm-tab-ai-rephrase" class="etm-tab-panel">
            <div class="air-studio-wrap">
              <!-- TOP STUDIO BAR -->
              <div class="air-topbar">
                <div class="air-topbar-left">
                  <div>
                    <h1 style="margin:0;font-size:17px;">✨ AI Creative Studio</h1>
                    <div style="font-size:11.5px;color:#94a3b8;">Chat naturally like ChatGPT to redesign creatives, subjects &amp; from names — all <code>[tags]</code> preserved.</div>
                  </div>
                  <div class="air-seg" id="air-target-pills">
                    <button type="button" class="air-seg-btn active" data-air-target="body">📧 Email Body</button>
                    <button type="button" class="air-seg-btn" data-air-target="subject">📝 Subject</button>
                    <button type="button" class="air-seg-btn" data-air-target="from_name">👤 FromName</button>
                  </div>
                </div>
                <div class="air-topbar-right">
                  <div class="air-seg" id="air-tier-pills" title="Smart (Pro) for creative redesigns & nuanced copy · Fast for sub-second tweaks">
                    <button type="button" class="air-seg-btn active" data-air-tier="smart">🧠 Smart (Pro)</button>
                    <button type="button" class="air-seg-btn" data-air-tier="fast">⚡ Fast</button>
                  </div>
                  <div class="air-seg" id="air-scope-wrap" title="Choose how freely AI edits HTML/CSS layout">
                    <button type="button" class="air-seg-btn active" data-air-scope="auto">✨ Auto</button>
                    <button type="button" class="air-seg-btn" data-air-scope="full_design">🎨 Redesign</button>
                    <button type="button" class="air-seg-btn" data-air-scope="copy_only">✍️ Copy Only</button>
                  </div>
                  <button type="button" class="ec-btn-small" id="air-prompts-toggle">📚 Saved Prompts (<span id="air-prompts-count">0</span>)</button>
                  <button type="button" class="ec-btn-small" id="air-reload-btn" title="Reload original text from Send Page">↻ Reload</button>
                </div>
              </div>

              <!-- SAVED PROMPTS QUICK BAR -->
              <div class="air-saved-bar">
                <span class="air-saved-label">📌 Saved:</span>
                <div class="air-saved-chips" id="air-saved-quick-chips">
                  <span style="font-size:11.5px;color:#64748b;">Loading saved prompts…</span>
                </div>
                <button type="button" class="ec-btn-small" id="air-open-new-prompt">+ New Prompt</button>
              </div>

              <!-- SAVED PROMPTS LIBRARY DRAWER -->
              <div class="air-saved-drawer" id="air-saved-drawer" hidden>
                <div class="air-row" style="justify-content:space-between;">
                  <div class="air-row">
                    <strong style="font-size:13.5px;color:#f8fafc;">📚 Saved Prompts Library</strong>
                    <span style="font-size:11.5px;color:#94a3b8;">Synced live across Main App &amp; PMTA Pulse</span>
                  </div>
                  <div class="air-row">
                    <input type="search" id="air-sp-search" class="air-input" style="width:190px;padding:5px 9px;font-size:12px;" placeholder="Search prompts..." />
                    <select id="air-sp-filter" class="air-input" style="width:auto;padding:5px 9px;font-size:12px;">
                      <option value="all_view">All Targets</option>
                      <option value="body">Email Body</option>
                      <option value="subject">Subject</option>
                      <option value="from_name">FromName</option>
                      <option value="all">Universal (All)</option>
                    </select>
                    <button type="button" class="ec-btn-primary" style="padding:5px 11px;font-size:12px;" id="air-sp-add-btn">+ New</button>
                    <button type="button" class="ec-btn-small" id="air-sp-close-btn">✕ Close</button>
                  </div>
                </div>

                <!-- Create / Edit Prompt Form -->
                <div class="air-saved-form" id="air-sp-form" hidden>
                  <input type="hidden" id="air-sp-edit-id" value="" />
                  <div class="air-row">
                    <input type="text" id="air-sp-title" class="air-input" style="flex:1;min-width:200px;" placeholder="Prompt title (e.g. 🎄 Christmas Promotion Redesign)" />
                    <select id="air-sp-target" class="air-input" style="width:auto;">
                      <option value="body">Email Body</option>
                      <option value="subject">Subject</option>
                      <option value="from_name">FromName</option>
                      <option value="all">All Targets</option>
                    </select>
                    <select id="air-sp-tier" class="air-input" style="width:auto;">
                      <option value="smart">🧠 Smart (Pro)</option>
                      <option value="fast">⚡ Fast</option>
                    </select>
                    <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:#cbd5e1;cursor:pointer;">
                      <input type="checkbox" id="air-sp-pinned" style="width:auto;" /> Pin to quick bar
                    </label>
                  </div>
                  <textarea id="air-sp-text" class="air-prompt-box" style="min-height:76px;" placeholder="Write the reusable prompt instruction..."></textarea>
                  <div class="air-row" style="justify-content:flex-end;">
                    <button type="button" class="ec-btn-small" id="air-sp-cancel-form">Cancel</button>
                    <button type="button" class="ec-btn-primary" style="padding:6px 14px;font-size:12px;" id="air-sp-save-form">💾 Save Prompt</button>
                  </div>
                </div>

                <div class="air-saved-grid" id="air-sp-grid"></div>
              </div>

              <!-- MAIN 2-COLUMN SPLIT STUDIO -->
              <div class="air-split">
                <!-- LEFT: CHAT & PROMPT COMPOSER -->
                <div class="air-panel">
                  <div class="air-row" style="justify-content:space-between;">
                    <span style="font-size:12px;font-weight:800;color:#94a3b8;text-transform:uppercase;">💬 AI Chat Assistant</span>
                    <div class="air-row">
                      <button type="button" class="ec-btn-small" id="air-undo-btn" disabled title="Step back to previous AI revision">↺ Undo</button>
                      <button type="button" class="ec-btn-small" id="air-reset-chat-btn" title="Clear chat and reset to original">⟲ Reset</button>
                    </div>
                  </div>

                  <div class="air-quick-chips" id="air-quick-chips"></div>

                  <div class="air-chat-log" id="air-chat-log"></div>

                  <!-- Quick Inline Save Current Prompt -->
                  <div class="air-save-inline" id="air-save-inline" hidden>
                    <input type="text" id="air-quick-save-title" class="air-input" style="flex:1;min-width:150px;padding:5px 8px;font-size:12px;" placeholder="Name this prompt (e.g. Christmas Promo)..." />
                    <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:#cbd5e1;cursor:pointer;">
                      <input type="checkbox" id="air-quick-save-pin" checked style="width:auto;" /> Pin
                    </label>
                    <button type="button" class="ec-btn-primary" style="padding:5px 10px;font-size:11.5px;" id="air-quick-save-go">Save</button>
                    <button type="button" class="ec-btn-small" id="air-quick-save-cancel">✕</button>
                  </div>

                  <div class="air-composer">
                    <textarea id="air-prompt-input" class="air-prompt-box" placeholder="Talk to AI like ChatGPT… e.g. 'Make this creative look like a Christmas promotion with a festive crimson &amp; gold header, keep Swedish and keep all [tags]'"></textarea>
                    <div class="air-row" style="justify-content:space-between;">
                      <div class="air-row">
                        <button type="button" class="ec-btn-small" id="air-save-current-btn" title="Save this prompt to your library">💾 Save Prompt</button>
                        <span id="air-status" style="font-size:12px;color:#94a3b8;"></span>
                      </div>
                      <button type="button" class="ec-btn-primary" id="air-run-btn">✨ Send to AI</button>
                    </div>
                  </div>
                </div>

                <!-- RIGHT: LIVE RESULT & PREVIEW / MULTI-OPTION PICKER -->
                <div class="air-panel">
                  <!-- BODY VIEW -->
                  <div id="air-right-body" style="display:flex;flex-direction:column;gap:10px;flex:1;">
                    <div class="air-row" style="justify-content:space-between;">
                      <div class="air-view-tabs" id="air-body-vtabs">
                        <button type="button" class="air-vtab active" data-air-bview="preview">👁️ Live Preview</button>
                        <button type="button" class="air-vtab" data-air-bview="code">&lt;/&gt; HTML Code</button>
                        <button type="button" class="air-vtab" data-air-bview="source">📄 Original Source</button>
                      </div>
                      <div class="air-row">
                        <button type="button" class="ec-btn-small" id="air-copy-body">Copy HTML</button>
                        <button type="button" class="ec-btn-small" id="air-to-injector">⚡ → Injector</button>
                        <button type="button" class="etm-apply-inline" id="air-apply-body">✓ Apply Body</button>
                      </div>
                    </div>

                    <div id="air-body-v-preview" style="display:flex;flex-direction:column;flex:1;">
                      <iframe id="air-body-preview" class="air-preview-tall" sandbox="" title="AI Creative Live Preview"></iframe>
                    </div>
                    <div id="air-body-v-code" style="display:none;flex-direction:column;flex:1;">
                      <textarea id="air-body-out" class="air-code-tall" placeholder="Live AI HTML output appears here (you can also edit it directly)..."></textarea>
                    </div>
                    <div id="air-body-v-source" style="display:none;flex-direction:column;flex:1;">
                      <textarea id="air-input" class="air-code-tall" placeholder="Paste or load your source Email Body HTML (or leave blank to generate from scratch)..."></textarea>
                    </div>

                    <div id="air-detected-tags" style="font-size:11.5px;color:#94a3b8;"></div>
                  </div>

                  <!-- SUBJECT / FROM_NAME VIEW -->
                  <div id="air-right-header" hidden style="display:flex;flex-direction:column;gap:10px;flex:1;">
                    <div>
                      <div class="air-row" style="justify-content:space-between;margin-bottom:4px;">
                        <label for="air-hdr-input" style="font-size:12px;font-weight:700;color:#cbd5e1;" id="air-input-label">Current Subject</label>
                        <div id="air-hdr-tags" style="font-size:11px;color:#94a3b8;"></div>
                      </div>
                      <input id="air-hdr-input" class="air-input" type="text" placeholder="Current Subject or FromName (optional — leave blank to generate from scratch)..." />
                    </div>

                    <div class="air-row" style="justify-content:space-between;padding-top:4px;border-top:1px solid #242e44;">
                      <div class="air-row">
                        <strong style="font-size:12.5px;color:#f8fafc;" id="air-opt-heading">AI Options</strong>
                        <button type="button" class="ec-btn-small" id="air-opt-sel-all">Select All</button>
                        <button type="button" class="ec-btn-small" id="air-opt-sel-none">Clear</button>
                      </div>
                      <div class="air-row">
                        <button type="button" class="ec-btn-small" id="air-opt-copy-sel" disabled>📋 Copy Selected</button>
                        <button type="button" class="etm-apply-inline" id="air-opt-apply-sel" disabled>✓ Apply Selected</button>
                      </div>
                    </div>

                    <div class="air-opt-list" id="air-sug-list">
                      <div style="padding:28px 16px;text-align:center;color:#64748b;font-size:12.5px;border:1px dashed #2a354d;border-radius:10px;">
                        Ask the AI on the left (e.g. <em>"Give me 10 Christmas Swedish subjects under 45 chars with [un_8]"</em>) or click a Saved Prompt / Quick Chip above.
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- FOOTER -->
        <footer class="etm-footer">
          <div class="etm-footer-info" id="etm-footer-info">Ready</div>
          <div class="etm-footer-actions">
            <button type="button" class="etm-util-btn" id="etm-copy-active">Copy Result</button>
            <button type="button" class="etm-util-btn" id="etm-cancel-btn">Cancel</button>
            <button type="button" class="etm-apply-main" id="etm-apply-btn">✓ Apply</button>
          </div>
        </footer>

        <div class="etm-toast" id="etm-toast"></div>
      </div>
    `;

    document.body.appendChild(div);
    _overlay = div;
    initSubjectConverterDom();
    initHomoglyphReferenceGrid();
    wireModalEvents();
    return div;
  }

  function showToast(msg) {
    const el = document.getElementById('etm-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
  }

  function flashButtonCopied(btn) {
    if (!btn) return;
    const orig = btn.textContent;
    btn.textContent = '✓ Copied';
    btn.classList.add('ec-copied');
    setTimeout(() => {
      btn.textContent = orig;
      btn.classList.remove('ec-copied');
    }, 1200);
  }

  function stopAutoRandom() {
    _ecAutoRandom = false;
    if (_ecAutoTimer) {
      clearTimeout(_ecAutoTimer);
      _ecAutoTimer = null;
    }
    const lbl = document.getElementById('ec-autoLabel');
    if (lbl) lbl.textContent = 'Enable auto-random';
  }

  /* ============================================================
     TAB 1 LOGIC — SUBJECT CONVERTER
     ============================================================ */
  function initSubjectConverterDom() {
    const sel = document.getElementById('ec-fontSelect');
    Object.keys(FONTS).forEach(name => {
      const o = document.createElement('option');
      o.value = name;
      o.textContent = name;
      sel.appendChild(o);
    });
    sel.value = 'Bold Serif';
    renderMultiFontChips();
  }

  function renderMultiFontChips() {
    const chipGrid = document.getElementById('ec-chipGrid');
    if (!chipGrid) return;
    chipGrid.innerHTML = '';
    Object.keys(FONTS).forEach(name => {
      if (name === 'Normal (plain ASCII)') return;
      const chip = document.createElement('div');
      chip.className = 'ec-chip' + (_selectedMultiFonts.includes(name) ? ' active' : '');
      chip.innerHTML = `<span class="ec-sample">${FONT_SAMPLES[name] || ''}</span> ${escHtml(name)} <span class="ec-x">✕</span>`;
      chip.addEventListener('click', () => {
        const idx = _selectedMultiFonts.indexOf(name);
        if (idx >= 0) {
          if (_selectedMultiFonts.length > 1) _selectedMultiFonts.splice(idx, 1);
        } else {
          _selectedMultiFonts.push(name);
        }
        renderMultiFontChips();
        runSubjectConvert();
      });
      chipGrid.appendChild(chip);
    });
  }

  function getActiveFontConverters() {
    const multiOn = document.getElementById('ec-multiToggle')?.checked;
    if (multiOn) {
      return _selectedMultiFonts.map(n => buildFontConverter(FONTS[n]));
    }
    const fontName = document.getElementById('ec-fontSelect')?.value || 'Bold Serif';
    return [buildFontConverter(FONTS[fontName])];
  }

  function buildStyledSubject(str, converters, density, protectBrackets) {
    const chars = [...String(str || '')];
    const mask = protectBrackets ? computeBracketMaskChars(chars) : null;
    let out = '';
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if ((!mask || !mask[i]) && /[A-Za-z]/.test(ch) && Math.random() < density) {
        const conv = converters[Math.floor(Math.random() * converters.length)];
        out += conv(ch);
      } else {
        out += ch;
      }
    }
    return out;
  }

  function updateSubjectPreviews() {
    const fontName = document.getElementById('ec-fontSelect')?.value || 'Bold Serif';
    const singleConv = buildFontConverter(FONTS[fontName]);
    const prevEl = document.getElementById('ec-fontPreview');
    if (prevEl) {
      prevEl.textContent = [...'AaBbCcDdEe'].map(c => /[A-Za-z]/.test(c) ? singleConv(c) : c).join('');
    }
    const mc = getActiveFontConverters();
    const multiPrevEl = document.getElementById('ec-multiPreview');
    if (multiPrevEl) {
      multiPrevEl.textContent = [...'AaBbCcDdEe'].map(c => /[A-Za-z]/.test(c) ? mc[Math.floor(Math.random() * mc.length)](c) : c).join('');
    }
  }

  function runSubjectConvert() {
    const input = document.getElementById('ec-input')?.value ?? '';
    const converters = getActiveFontConverters();
    const density = (parseInt(document.getElementById('ec-density')?.value || '60', 10)) / 100;
    const protectBrackets = !!document.getElementById('ec-protectTags')?.checked;

    const mixed = buildStyledSubject(input, converters, density, protectBrackets);
    const allFont = buildStyledSubject(input, converters, 1.0, protectBrackets);

    const setOut = (id, val) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.dataset.rawVal = val;
      el.textContent = val || '—';
    };

    setOut('ec-plain', input);
    setOut('ec-mixed', mixed);
    setOut('ec-qp', encodeFull('Q', input, protectBrackets));
    setOut('ec-b64', encodeFull('B', input, protectBrackets));
    setOut('ec-qpMix', encodeInterleaved(mixed, 'Q', protectBrackets));
    setOut('ec-b64Mix', encodeInterleaved(mixed, 'B', protectBrackets));
    setOut('ec-qpFullMix', encodeFull('Q', mixed, protectBrackets));
    setOut('ec-b64FullMix', encodeFull('B', mixed, protectBrackets));
    setOut('ec-allFont', allFont);
    setOut('ec-qpAllFont', encodeFull('Q', allFont, protectBrackets));
    setOut('ec-b64AllFont', encodeFull('B', allFont, protectBrackets));

    updateSubjectPreviews();
    syncSelectedEcWrap();
    syncFooterAndHeader();
  }

  function syncSelectedEcWrap() {
    if (!_overlay) return;
    _overlay.querySelectorAll('[data-ec-wrap]').forEach(w => {
      w.classList.toggle('is-selected', w.getAttribute('data-ec-wrap') === _selectedEcId);
    });
  }

  function getEcValue(id) {
    const el = document.getElementById(id);
    if (!el) return '';
    if (el.dataset.rawVal !== undefined) return el.dataset.rawVal;
    const t = el.textContent || '';
    return t === '—' ? '' : t;
  }

  /* ============================================================
     TAB 2 LOGIC — HTML TAG INJECTOR
     ============================================================ */
  function readInjectorOptions() {
    const seed = Math.max(1, parseInt(document.getElementById('ti-seed')?.value || '1337', 10) || 1);
    const checked = new Set(
      [..._overlay.querySelectorAll('.ti-tagchk:checked')].map(c => c.value)
    );
    const tags = TAG_STYLES.filter(t => checked.has(t.tag));
    return {
      rnd: mulberry32(seed),
      density: (+(document.getElementById('ti-density')?.value || 35)) / 100,
      maxPerWord: Math.max(1, +(document.getElementById('ti-maxPerWord')?.value || 2)),
      minWord: Math.max(2, +(document.getElementById('ti-minWord')?.value || 3)),
      tags: tags.length ? tags : TAG_STYLES,
      specificText: document.getElementById('ti-specificText')?.value || '[ua_2_5]',
    };
  }

  function runTagInjector() {
    const inputEl = document.getElementById('ti-input');
    const outputEl = document.getElementById('ti-output');
    const previewEl = document.getElementById('ti-preview');
    if (!inputEl || !outputEl || !previewEl) return;

    const src = inputEl.value;
    if (!src.trim()) {
      outputEl.value = '';
      document.getElementById('ti-inStats').textContent = '0 chars';
      document.getElementById('ti-outStats').textContent = '0 chars';
      document.getElementById('ti-previewStats').textContent = '—';
      previewEl.srcdoc = '';
      syncFooterAndHeader();
      return;
    }

    const opts = readInjectorOptions();
    const stats = { injections: 0 };
    let out = '';
    try {
      out = obfuscateHtml(src, opts, stats);
    } catch (err) {
      showToast('Error: ' + err.message);
      return;
    }

    outputEl.value = out;
    document.getElementById('ti-inStats').textContent = src.length.toLocaleString('en-US') + ' chars';
    document.getElementById('ti-outStats').textContent = out.length.toLocaleString('en-US') + ' chars';
    document.getElementById('ti-previewStats').textContent = stats.injections.toLocaleString('en-US') + ' injected';
    previewEl.srcdoc = out;
    syncFooterAndHeader();
  }

  /* ============================================================
     TAB 3 LOGIC — HOMOGLYPH MIXER
     ============================================================ */
  function initHomoglyphReferenceGrid() {
    const grid = document.getElementById('hm-entityGrid');
    if (!grid) return;
    grid.innerHTML = HM_EXAMPLES.map(item => `
      <div class="hm-entity-item">
        <span class="char">${escHtml(item.orig)} → ${escHtml(item.repl)}</span>
        <span class="code">&amp;#${item.code};</span>
        <span class="label">${escHtml(item.label)}</span>
      </div>
    `).join('');
  }

  function runHomoglyphMixer(overrideDensity) {
    const input = document.getElementById('hm-input')?.value ?? '';
    const sliderDensity = (parseInt(document.getElementById('hm-density')?.value || '60', 10)) / 100;
    const density = overrideDensity !== undefined ? overrideDensity : sliderDensity;
    const mode = document.getElementById('hm-entityMode')?.value || 'decimal';
    const skipHtml = !!document.getElementById('hm-skipHtml')?.checked;

    const { entityOut, unicodeOut } = convertHomoglyphs(input, density, mode, skipHtml);
    _hmLastEntity = entityOut;
    _hmLastUnicode = unicodeOut;

    const entEl = document.getElementById('hm-entityOutput');
    if (entEl) entEl.textContent = entityOut || '—';

    const hasHtml = /<[a-zA-Z!/]/.test(input);
    const prevDiv = document.getElementById('hm-visualPreview');
    const prevFrame = document.getElementById('hm-previewFrame');

    if (hasHtml) {
      if (prevDiv) prevDiv.hidden = true;
      if (prevFrame) {
        prevFrame.hidden = false;
        prevFrame.srcdoc = entityOut || '';
      }
    } else {
      if (prevFrame) {
        prevFrame.hidden = true;
        prevFrame.srcdoc = '';
      }
      if (prevDiv) {
        prevDiv.hidden = false;
        prevDiv.textContent = unicodeOut || '—';
      }
    }
    syncFooterAndHeader();
  }

  /* ============================================================
     ACTIVE TARGET, UNDO & APPLY COORDINATION
     ============================================================ */
  function targetDisplayLabel(t) {
    if (t === 'body') return 'Email Body';
    if (t === 'from_name') return 'FromName';
    return 'Subject';
  }

  function undoKeyForTarget(t) {
    const base = String(_session?.undoKey || 'etm');
    const prefix = base.includes('-') ? base.split('-')[0] : base;
    return `${prefix}::${t}`;
  }

  function initialValForTarget(t) {
    const ctx = _session?.context || {};
    if (t === 'body') return _session?.target === 'body' ? (_session?.initialValue ?? '') : (ctx.body ?? '');
    if (t === 'from_name') return _session?.target === 'from_name' ? (_session?.initialValue ?? '') : (ctx.fromName ?? '');
    return _session?.target === 'subject' ? (_session?.initialValue ?? '') : (ctx.subject ?? '');
  }

  function currentActiveResult() {
    if (_activeTab === 'tab-converter') {
      const info = EC_VARIANTS[_selectedEcId] || EC_VARIANTS['ec-qpMix'];
      const val = getEcValue(_selectedEcId);
      const isRfc = info.rfc || looksRfc2047(val);
      const tLabel = targetDisplayLabel(_headerTarget);
      return {
        value: val,
        applyTarget: _headerTarget,
        variant: _selectedEcId,
        isRfc2047: isRfc,
        summary: `Subject Converter · <strong>${escHtml(info.label)}</strong> (${val.length.toLocaleString()} chars) → <strong>${escHtml(tLabel)}</strong>`,
        btnText: `✓ Apply to ${tLabel}`,
      };
    }
    if (_activeTab === 'tab-ai-rephrase') {
      const tLabel = targetDisplayLabel(_airTarget);
      if (_airTarget === 'body') {
        const val = document.getElementById('air-body-out')?.value || _airLastHtml || document.getElementById('air-input')?.value || '';
        return {
          value: val,
          applyTarget: 'body',
          variant: 'ai-studio',
          isRfc2047: false,
          summary: `AI Creative Studio · <strong>${val.length.toLocaleString()} chars</strong> → <strong>Email Body</strong>`,
          btnText: '✓ Apply to Email Body',
        };
      }
      const val = _airLastSelectedText || document.getElementById('air-hdr-input')?.value || '';
      const lineCnt = val ? val.split('\n').filter(Boolean).length : 0;
      const singleFirst = lineCnt > 1 ? val.split('\n').filter(Boolean)[0] : val;
      return {
        value: singleFirst,
        applyTarget: _airTarget,
        variant: 'ai-studio',
        isRfc2047: false,
        summary: `AI Creative Studio${lineCnt > 1 ? ` (<strong>${lineCnt} selected</strong>)` : ''} → <strong>${escHtml(tLabel)}</strong>`,
        btnText: lineCnt > 1 ? `✓ Apply #1 &amp; Copy ${lineCnt} to ${tLabel}` : `✓ Apply to ${tLabel}`,
      };
    }
        if (_activeTab === 'tab-injector') {
      const val = document.getElementById('ti-output')?.value ?? '';
      return {
        value: val,
        applyTarget: 'body',
        variant: 'tag-injector',
        isRfc2047: false,
        summary: `Tag Injector · <strong>${val.length.toLocaleString()} chars</strong> → <strong>Email Body</strong>`,
        btnText: '✓ Apply to Email Body',
      };
    }
    // tab-entities (Homoglyph Mixer)
    const openedForHeader = _session?.target === 'subject' || _session?.target === 'from_name';
    const hasHtml = /<[a-zA-Z!/]/.test(document.getElementById('hm-input')?.value || '');
    if (openedForHeader && !hasHtml) {
      const tLabel = targetDisplayLabel(_headerTarget);
      return {
        value: _hmLastUnicode,
        applyTarget: _headerTarget,
        variant: 'homoglyph-unicode',
        isRfc2047: false,
        summary: `Homoglyph Mixer (Unicode) · <strong>${_hmLastUnicode.length.toLocaleString()} chars</strong> → <strong>${escHtml(tLabel)}</strong>`,
        btnText: `✓ Apply Unicode to ${tLabel}`,
      };
    }
    return {
      value: _hmLastEntity,
      applyTarget: 'body',
      variant: 'homoglyph-entities',
      isRfc2047: false,
      summary: `Homoglyph Mixer (HTML Entities) · <strong>${_hmLastEntity.length.toLocaleString()} chars</strong> → <strong>Email Body</strong>`,
      btnText: '✓ Apply to Email Body',
    };
  }

  function syncFooterAndHeader() {
    if (!_overlay || !_session) return;
    const res = currentActiveResult();
    const tLabel = targetDisplayLabel(res.applyTarget);

    const pill = document.getElementById('etm-target-pill');
    if (pill) pill.textContent = `Target: ${tLabel}`;

    const applyBtn = document.getElementById('etm-apply-btn');
    if (applyBtn) applyBtn.textContent = res.btnText;

    const infoEl = document.getElementById('etm-footer-info');
    if (infoEl) infoEl.innerHTML = res.summary;

    const ecLabel = document.getElementById('ec-input-label');
    if (ecLabel) ecLabel.textContent = _headerTarget === 'from_name' ? 'Your FromName' : 'Your Subject';

    _overlay.querySelectorAll('[data-ec-target]').forEach(btn => {
      btn.classList.toggle('active-pill', btn.getAttribute('data-ec-target') === _headerTarget);
    });

    const hmHeaderBtn = document.getElementById('hm-apply-unicode');
    if (hmHeaderBtn) {
      hmHeaderBtn.textContent = `✓ Apply Unicode to ${targetDisplayLabel(_headerTarget)}`;
    }

    const uKey = undoKeyForTarget(res.applyTarget);
    const undoBtn = document.getElementById('etm-undo-btn');
    if (undoBtn) {
      undoBtn.hidden = !_undoSnapshots.has(uKey);
      if (!undoBtn.hidden) {
        undoBtn.textContent = `↺ Undo Last ${tLabel}`;
      }
    }
  }

  function switchTab(tabId) {
    _activeTab = tabId;
    if (tabId !== 'tab-converter') stopAutoRandom();
    _overlay.querySelectorAll('.etm-tab-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-etm-tab') === tabId);
    });
    _overlay.querySelectorAll('.etm-tab-panel').forEach(p => {
      p.classList.toggle('active', p.id === `etm-${tabId}`);
    });

    if (tabId === 'tab-converter') runSubjectConvert();
    else if (tabId === 'tab-injector') runTagInjector();
    else if (tabId === 'tab-entities') runHomoglyphMixer();
    else if (tabId === 'tab-ai-rephrase' && typeof window._etmSyncAir === 'function') window._etmSyncAir(false);
  }

  function applyResultAndClose(val, meta) {
    if (!_session) return;
    const target = meta.applyTarget || _session.target || 'body';
    const uKey = undoKeyForTarget(target);
    const prevVal = initialValForTarget(target);
    if (prevVal !== undefined) {
      _undoSnapshots.set(uKey, prevVal);
    }
    const cb = _session.onApply;
    closeModal();
    if (typeof cb === 'function') {
      cb(val, meta);
    }
  }

  function closeModal() {
    stopAutoRandom();
    if (!_overlay) return;
    _overlay.hidden = true;
    _session = null;
  }

  /* ============================================================
     EVENT WIRING
     ============================================================ */
  function wireModalEvents() {
    _overlay.addEventListener('click', (e) => {
      if (e.target === _overlay) closeModal();
    });

    document.getElementById('etm-close-btn').addEventListener('click', closeModal);
    document.getElementById('etm-cancel-btn').addEventListener('click', closeModal);

    document.getElementById('etm-apply-btn').addEventListener('click', () => {
      const res = currentActiveResult();
      applyResultAndClose(res.value, {
        tab: _activeTab,
        variant: res.variant,
        isRfc2047: res.isRfc2047,
        applyTarget: res.applyTarget,
      });
    });

    document.getElementById('etm-copy-active').addEventListener('click', async (e) => {
      const res = currentActiveResult();
      if (await copySafe(res.value)) {
        flashButtonCopied(e.currentTarget);
        showToast('Copied to clipboard');
      }
    });

    document.getElementById('etm-undo-btn').addEventListener('click', () => {
      if (!_session) return;
      const res = currentActiveResult();
      const target = res.applyTarget;
      const uKey = undoKeyForTarget(target);
      if (!_undoSnapshots.has(uKey)) return;
      const prev = _undoSnapshots.get(uKey);
      _undoSnapshots.delete(uKey);
      const cb = _session.onApply;
      closeModal();
      if (typeof cb === 'function') {
        cb(prev, {
          tab: 'undo',
          variant: 'undo',
          isRfc2047: looksRfc2047(prev),
          applyTarget: target,
        });
      }
    });

    // Main Tabs
    _overlay.querySelectorAll('.etm-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-etm-tab')));
    });

    // ---- Tab 1: Subject Converter ----
    const ecInput = document.getElementById('ec-input');
    const ecFontSel = document.getElementById('ec-fontSelect');
    const ecDensity = document.getElementById('ec-density');
    const ecMulti = document.getElementById('ec-multiToggle');
    const ecProtect = document.getElementById('ec-protectTags');

    ecInput.addEventListener('input', runSubjectConvert);
    ecFontSel.addEventListener('change', runSubjectConvert);
    ecProtect.addEventListener('change', runSubjectConvert);
    ecDensity.addEventListener('input', () => {
      document.getElementById('ec-densityVal').textContent = ecDensity.value + '%';
      runSubjectConvert();
    });
    ecMulti.addEventListener('change', () => {
      document.getElementById('ec-multiPanel').classList.toggle('show', ecMulti.checked);
      runSubjectConvert();
    });

    _overlay.querySelectorAll('[data-ec-target]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextTarget = btn.getAttribute('data-ec-target') || 'subject';
        if (nextTarget === _headerTarget) return;
        _headerTarget = nextTarget;
        const ctx = _session?.context || {};
        const raw = nextTarget === 'from_name' ? (ctx.fromName || '') : (ctx.subject || '');
        ecInput.value = stripStyledFontsToPlain(decodeRfc2047(raw));
        runSubjectConvert();
      });
    });

    document.getElementById('ec-reset-plain').addEventListener('click', () => {
      ecInput.value = stripStyledFontsToPlain(decodeRfc2047(ecInput.value));
      runSubjectConvert();
      showToast('Reset input to plain ASCII');
    });

    document.getElementById('ec-btn-convert').addEventListener('click', runSubjectConvert);
    document.getElementById('ec-btn-reroll').addEventListener('click', runSubjectConvert);
    document.getElementById('ec-btn-auto').addEventListener('click', () => {
      _ecAutoRandom = !_ecAutoRandom;
      document.getElementById('ec-autoLabel').textContent = _ecAutoRandom ? 'Disable auto-random' : 'Enable auto-random';
      const loop = () => {
        if (!_ecAutoRandom || !_overlay || _overlay.hidden) return;
        runSubjectConvert();
        _ecAutoTimer = setTimeout(loop, 1200);
      };
      if (_ecAutoRandom) loop();
      else if (_ecAutoTimer) { clearTimeout(_ecAutoTimer); _ecAutoTimer = null; }
    });

    _overlay.querySelectorAll('[data-ec-wrap]').forEach(wrap => {
      wrap.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        _selectedEcId = wrap.getAttribute('data-ec-wrap') || 'ec-qpMix';
        syncSelectedEcWrap();
        syncFooterAndHeader();
      });
    });

    _overlay.querySelectorAll('[data-ec-copy]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-ec-copy');
        const val = getEcValue(id);
        if (await copySafe(val)) {
          flashButtonCopied(btn);
          showToast('Copied to clipboard');
        }
      });
    });

    _overlay.querySelectorAll('[data-ec-apply]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-ec-apply');
        const info = EC_VARIANTS[id] || EC_VARIANTS['ec-plain'];
        const val = getEcValue(id);
        applyResultAndClose(val, {
          tab: 'tab-converter',
          variant: id,
          isRfc2047: info.rfc || looksRfc2047(val),
          applyTarget: _headerTarget,
        });
      });
    });

    // ---- Tab 2: HTML Tag Injector ----
    const tiInput = document.getElementById('ti-input');
    const tiOutput = document.getElementById('ti-output');
    let tiDebounce = null;
    const scheduleInjector = () => {
      clearTimeout(tiDebounce);
      tiDebounce = setTimeout(runTagInjector, 220);
    };

    tiInput.addEventListener('input', scheduleInjector);
    _overlay.querySelectorAll('.ti-ctrl').forEach(el => {
      el.addEventListener('input', () => {
        document.getElementById('ti-densityVal').textContent = document.getElementById('ti-density').value + '%';
        scheduleInjector();
      });
      el.addEventListener('change', () => {
        _overlay.querySelectorAll('.ti-chip').forEach(lbl => {
          const chk = lbl.querySelector('input[type="checkbox"]');
          if (chk) lbl.classList.toggle('is-checked', chk.checked);
        });
        scheduleInjector();
      });
    });

    document.getElementById('ti-btnSeed').addEventListener('click', () => {
      document.getElementById('ti-seed').value = Math.floor(Math.random() * 999999) + 1;
      runTagInjector();
    });

    document.getElementById('ti-btnSample').addEventListener('click', () => {
      tiInput.value = TI_SAMPLE_HTML;
      runTagInjector();
      showToast('Sample HTML loaded');
    });

    document.getElementById('ti-btnPreview').addEventListener('click', () => {
      document.getElementById('ti-preview').srcdoc = tiOutput.value;
      showToast('Preview refreshed');
    });

    document.getElementById('ti-btnCopy').addEventListener('click', async (e) => {
      if (!tiOutput.value) { showToast('Nothing to copy'); return; }
      if (await copySafe(tiOutput.value)) {
        flashButtonCopied(e.currentTarget);
        showToast('Copied to clipboard');
      }
    });

    document.getElementById('ti-btnDownload').addEventListener('click', () => {
      if (!tiOutput.value) { showToast('Nothing to download'); return; }
      const blob = new Blob([tiOutput.value], { type: 'text/html;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'obfuscated.html';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    });

    document.getElementById('ti-btnToHomoglyph').addEventListener('click', () => {
      const src = tiOutput.value || tiInput.value || '';
      document.getElementById('hm-input').value = src;
      document.getElementById('hm-skipHtml').checked = true;
      switchTab('tab-entities');
      showToast('Loaded Obfuscated HTML into Homoglyph Mixer');
    });

    document.getElementById('ti-btnApply').addEventListener('click', () => {
      applyResultAndClose(tiOutput.value, {
        tab: 'tab-injector',
        variant: 'tag-injector',
        isRfc2047: false,
        applyTarget: 'body',
      });
    });

    // ---- Tab 3: Homoglyph Mixer ----
    const hmInput = document.getElementById('hm-input');
    const hmDensity = document.getElementById('hm-density');
    const hmMode = document.getElementById('hm-entityMode');
    const hmSkipHtml = document.getElementById('hm-skipHtml');

    let hmDebounce = null;
    hmInput.addEventListener('input', () => {
      clearTimeout(hmDebounce);
      hmDebounce = setTimeout(() => runHomoglyphMixer(), 180);
    });
    hmDensity.addEventListener('input', () => {
      document.getElementById('hm-densityVal').textContent = hmDensity.value + '%';
      runHomoglyphMixer();
    });
    hmMode.addEventListener('change', () => runHomoglyphMixer());
    hmSkipHtml.addEventListener('change', () => runHomoglyphMixer());

    document.getElementById('hm-btn-convert').addEventListener('click', () => runHomoglyphMixer());
    document.getElementById('hm-btn-reroll').addEventListener('click', () => runHomoglyphMixer());
    document.getElementById('hm-btn-all').addEventListener('click', () => runHomoglyphMixer(1.0));

    document.getElementById('hm-load-body').addEventListener('click', () => {
      hmInput.value = document.getElementById('ti-input')?.value || _session?.context?.body || '';
      hmSkipHtml.checked = true;
      runHomoglyphMixer();
      showToast('Loaded Email Body');
    });
    document.getElementById('hm-load-injector').addEventListener('click', () => {
      if (!tiOutput.value && tiInput.value) runTagInjector();
      hmInput.value = tiOutput.value || tiInput.value || '';
      hmSkipHtml.checked = true;
      runHomoglyphMixer();
      showToast('Loaded Tag Injector output');
    });
    document.getElementById('hm-load-subj').addEventListener('click', () => {
      const rawSubj = document.getElementById('ec-input')?.value || _session?.context?.subject || '';
      hmInput.value = stripStyledFontsToPlain(decodeRfc2047(rawSubj));
      runHomoglyphMixer();
      showToast('Loaded Subject text');
    });

    document.getElementById('hm-copy-entity').addEventListener('click', async (e) => {
      if (await copySafe(_hmLastEntity)) {
        flashButtonCopied(e.currentTarget);
        showToast('Entity output copied');
      }
    });

    document.getElementById('hm-copy-unicode').addEventListener('click', async (e) => {
      if (await copySafe(_hmLastUnicode)) {
        flashButtonCopied(e.currentTarget);
        showToast('Unicode preview copied');
      }
    });

    document.getElementById('hm-apply-body').addEventListener('click', () => {
      applyResultAndClose(_hmLastEntity, {
        tab: 'tab-entities',
        variant: 'homoglyph-entities',
        isRfc2047: false,
        applyTarget: 'body',
      });
    });

    document.getElementById('hm-apply-unicode').addEventListener('click', () => {
      applyResultAndClose(_hmLastUnicode, {
        tab: 'tab-entities',
        variant: 'homoglyph-unicode',
        isRfc2047: false,
        applyTarget: _headerTarget,
      });
    });

    // ---- Tab 4: Conversational AI Creative Studio + Saved Prompts ----
    let _airTier = (function () {
      try { return localStorage.getItem('etm_air_tier') === 'fast' ? 'fast' : 'smart'; } catch (_e) { return 'smart'; }
    })();
    let _airEditScope = 'auto'; // 'auto' | 'full_design' | 'copy_only'
    let _airBodyView = 'preview'; // 'preview' | 'code' | 'source'
    let _airSavedPrompts = [];
    let _airPromptsLoaded = false;

    const _airChats = {
      body: { history: [], revisions: [], revIdx: -1, original: '' },
      subject: { history: [], options: [], checked: new Set(), original: '' },
      from_name: { history: [], options: [], checked: new Set(), original: '' },
    };

    function _airApiBase() {
      return (window.ETM_REPHRASE_URL || '/api/jm/ai/rephrase').replace(/\/rephrase\/?$/, '');
    }

    async function _airApiReq(method, path, bodyObj) {
      const url = _airApiBase() + path;
      const _pulseApi = (window.API && typeof window.API.post === 'function')
        ? window.API
        : (typeof API !== 'undefined' && API && typeof API.post === 'function' ? API : null);
      if (method === 'POST' && _pulseApi && typeof _pulseApi.post === 'function') {
        return await _pulseApi.post(url, bodyObj || {});
      }
      if (method === 'GET' && _pulseApi && typeof _pulseApi.get === 'function') {
        return await _pulseApi.get(url);
      }
      const hdrs = { 'Content-Type': 'application/json' };
      if (method !== 'GET' && url.startsWith('/api/ai')) {
        try {
          const mr = await fetch('/api/auth/me', { credentials: 'same-origin' });
          const md = mr.ok ? await mr.json().catch(() => null) : null;
          if (md && md.csrf_token) hdrs['X-CSRF-Token'] = String(md.csrf_token);
        } catch (_e) {}
      }
      const opts = { method, headers: hdrs, credentials: 'same-origin' };
      if (method !== 'GET' && bodyObj !== undefined) opts.body = JSON.stringify(bodyObj);
      const resp = await fetch(url, opts);
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data.ok === false) {
        throw new Error((data && data.error) || `Request failed (HTTP ${resp.status})`);
      }
      return data;
    }

    function _airCurChat() {
      return _airChats[_airTarget] || _airChats.body;
    }

    function _airCurrentSourceText() {
      if (_airTarget === 'body') {
        return (document.getElementById('air-body-out')?.value || _airLastHtml || document.getElementById('air-input')?.value || '').trim();
      }
      return (document.getElementById('air-hdr-input')?.value || '').trim();
    }

    function _airSelectedOptionsList() {
      const ch = _airChats[_airTarget];
      if (!ch || !Array.isArray(ch.options) || !ch.options.length) return [];
      const out = [];
      ch.options.forEach((o, idx) => {
        if (ch.checked.has(idx) && o && o.text) out.push(o.text);
      });
      return out;
    }

    function updateAirDetectedTags(missingTags) {
      const raw = _airTarget === 'body'
        ? (document.getElementById('air-body-out')?.value || document.getElementById('air-input')?.value || '')
        : (document.getElementById('air-hdr-input')?.value || '');
      const box = document.getElementById(_airTarget === 'body' ? 'air-detected-tags' : 'air-hdr-tags');
      if (!box) return;
      const tags = Array.from(new Set(raw.match(/\[[a-zA-Z0-9_.:-]+\]/g) || []));
      let html = !tags.length
        ? 'No <code>[tags]</code> detected yet — any tags you use are kept 100% verbatim.'
        : 'Protected tags: ' + tags.map(tg => `<span class="air-tags-chip">${escHtml(tg)}</span>`).join('');
      if (Array.isArray(missingTags) && missingTags.length) {
        html += ` <span style="color:#fca5a5;font-weight:700;margin-left:6px;">⚠️ Missing: ${missingTags.map(escHtml).join(', ')}</span>`;
      }
      box.innerHTML = html;
    }

    function setAirBodyView(view) {
      _airBodyView = view;
      _overlay.querySelectorAll('[data-air-bview]').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-air-bview') === view);
      });
      const pv = document.getElementById('air-body-v-preview');
      const cd = document.getElementById('air-body-v-code');
      const sr = document.getElementById('air-body-v-source');
      if (pv) pv.style.display = (view === 'preview') ? 'flex' : 'none';
      if (cd) cd.style.display = (view === 'code') ? 'flex' : 'none';
      if (sr) sr.style.display = (view === 'source') ? 'flex' : 'none';
    }

    function _airRefreshBodyPreview(htmlVal) {
      const fr = document.getElementById('air-body-preview');
      if (fr) {
        fr.srcdoc = htmlVal || '<div style="font-family:system-ui,sans-serif;padding:40px 24px;color:#64748b;text-align:center;">No HTML creative loaded yet — ask the AI on the left to build one from scratch, or click <b>Original Source</b> to paste HTML!</div>';
      }
    }

    function _airSyncUndoBtn() {
      const btn = document.getElementById('air-undo-btn');
      if (!btn) return;
      if (_airTarget === 'body') {
        btn.disabled = !(_airChats.body.revIdx > 0);
        btn.title = _airChats.body.revIdx > 0 ? `Undo to v${_airChats.body.revIdx}` : 'Nothing to undo';
      } else {
        btn.disabled = true;
      }
    }

    function _airRenderQuickChips() {
      const box = document.getElementById('air-quick-chips');
      if (!box) return;
      const presets = _airTarget === 'body' ? [
        { label: '🎄 Christmas Promo', prompt: 'Make this creative look like a festive Christmas promotion with a rich red & gold holiday header banner, clean spacing, and strong CTA — keep the same language and all [tags] verbatim.' },
        { label: '🔥 Stronger CTA', prompt: 'Make the copy punchier and more urgent with a high-contrast, irresistible CTA button — keep the same language and all [tags].' },
        { label: '🕊️ Soft & Inbox-Safe', prompt: 'Soften the tone to feel warm, natural, human, and spam-filter safe without hype — keep all [tags].' },
        { label: '🎨 Fresh Redesign', prompt: 'Give this email a fresh, modern, agency-grade HTML/CSS visual redesign with clean hierarchy and elevated persuasive copy — keep the same language and all [tags].' },
        { label: '✂️ Shorter & Cleaner', prompt: 'Shorten the copy by ~35% so it reads fast and punchy with clear scannable structure — keep all [tags].' },
      ] : _airTarget === 'subject' ? [
        { label: '🎄 10 Christmas Subjects', prompt: 'Generate 10 festive Christmas promotion subject lines matching this offer\'s language, under 48 characters, natural inbox-safe wording.' },
        { label: '🛡️ 8 Inbox-Safe', prompt: 'Generate 8 natural, human, curiosity-led subject lines under 45 chars that avoid spam trigger words.' },
        { label: '🔥 8 High-Urgency', prompt: 'Generate 8 punchy, high-converting urgent subject lines that drive clicks without all-caps shouting.' },
        { label: '✂️ Make Shorter', prompt: 'Make 8 ultra-short, crisp subject lines under 35 characters keeping the core offer hook.' },
      ] : [
        { label: '👤 8 Friendly Human', prompt: 'Generate 8 realistic, warm human sender From Names appropriate for this offer\'s country/language.' },
        { label: '🏢 8 Brand / Team', prompt: 'Generate 8 clean, trustworthy brand & customer-team style From Names matching this offer.' },
        { label: '🎄 8 Holiday Senders', prompt: 'Generate 8 festive, warm Christmas / holiday campaign From Names that still feel natural in the inbox.' },
      ];
      box.innerHTML = presets.map((p, i) =>
        `<button type="button" class="air-qchip" data-air-qidx="${i}">${escHtml(p.label)}</button>`
      ).join('');
      box.querySelectorAll('[data-air-qidx]').forEach(btn => {
        btn.addEventListener('click', () => {
          const item = presets[Number(btn.getAttribute('data-air-qidx'))];
          if (!item) return;
          const inp = document.getElementById('air-prompt-input');
          if (inp) inp.value = item.prompt;
          sendAirChatMessage(item.prompt);
        });
      });
    }

    function _airRenderChatLog(thinking) {
      const logEl = document.getElementById('air-chat-log');
      if (!logEl) return;
      const ch = _airCurChat();
      const welcome = _airTarget === 'body'
        ? 'Tell me anything you want to change — e.g. <em>"Make this creative look like a Christmas promotion"</em>, <em>"Change the button to dark green &amp; shorten paragraph 2"</em>, or <em>"Translate to German"</em>. Follow-up messages edit your latest preview!'
        : (_airTarget === 'subject'
          ? 'Ask for any subjects — e.g. <em>"Give me 10 Christmas Swedish subjects under 45 chars with [un_8]"</em>, then follow up with <em>"Make #2 and #5 shorter"</em>!'
          : 'Ask for any From Names — e.g. <em>"Give me 8 trustworthy Swedish wellness From Names"</em> or <em>"Make them sound more personal"</em>!');
      let html = `<div class="air-bubble sys">${welcome}</div>`;
      (ch.history || []).forEach((m) => {
        if (m.role === 'user') {
          html += `<div class="air-bubble user">${escHtml(m.content)}</div>`;
        } else {
          const bullets = Array.isArray(m.changes) && m.changes.length
            ? `<ul>${m.changes.map(c => `<li>${escHtml(c)}</li>`).join('')}</ul>`
            : '';
          const restoreBtn = (_airTarget === 'body' && typeof m.revIdx === 'number' && _airChats.body.revisions[m.revIdx])
            ? `<button type="button" class="ec-btn-small" data-air-restore="${m.revIdx}" style="padding:2px 7px;font-size:11px;">↺ Restore v${m.revIdx + 1}</button>`
            : '';
          const metaLine = (m.model || restoreBtn)
            ? `<div class="air-bubble-meta"><span>${m.model ? `🤖 ${escHtml(m.model)}` : ''}</span>${restoreBtn}</div>`
            : '';
          html += `<div class="air-bubble ai"><div>${escHtml(m.content)}</div>${bullets}${metaLine}</div>`;
        }
      });
      if (thinking) {
        html += `<div class="air-bubble ai"><div class="air-typing"><span></span><span></span><span></span></div> <span style="font-size:11.5px;color:#94a3b8;margin-left:6px;">AI is crafting your ${_airTarget === 'body' ? 'creative' : 'options'}…</span></div>`;
      }
      logEl.innerHTML = html;
      logEl.scrollTop = logEl.scrollHeight;
      logEl.querySelectorAll('[data-air-restore]').forEach(btn => {
        btn.addEventListener('click', () => {
          const rIdx = Number(btn.getAttribute('data-air-restore'));
          const rev = _airChats.body.revisions[rIdx];
          if (!rev) return;
          _airChats.body.revIdx = rIdx;
          _airLastHtml = rev;
          const outTa = document.getElementById('air-body-out');
          if (outTa) outTa.value = rev;
          _airRefreshBodyPreview(rev);
          _airSyncUndoBtn();
          updateAirDetectedTags();
          syncFooterAndHeader();
          showToast(`Restored creative v${rIdx + 1}`);
        });
      });
    }

    function _airRenderHeaderOptions() {
      const listEl = document.getElementById('air-sug-list');
      const headEl = document.getElementById('air-opt-heading');
      const copySelBtn = document.getElementById('air-opt-copy-sel');
      const applySelBtn = document.getElementById('air-opt-apply-sel');
      const ch = _airChats[_airTarget];
      if (!listEl || !ch) return;
      const opts = ch.options || [];
      const selList = _airSelectedOptionsList();
      _airLastSelectedText = selList.length ? selList.join('\n') : (opts[0]?.text || '');

      if (headEl) headEl.textContent = opts.length ? `AI Options (${opts.length}) · ${selList.length} selected` : 'AI Options';
      if (copySelBtn) {
        copySelBtn.disabled = !selList.length;
        copySelBtn.textContent = selList.length > 1 ? `📋 Copy Selected (${selList.length} lines)` : '📋 Copy Selected';
      }
      if (applySelBtn) {
        applySelBtn.disabled = !selList.length;
        applySelBtn.textContent = selList.length > 1 ? `✓ Apply Selected (${selList.length})` : `✓ Apply to ${targetDisplayLabel(_airTarget)}`;
      }
      if (!opts.length) {
        listEl.innerHTML = `<div style="padding:28px 16px;text-align:center;color:#64748b;font-size:12.5px;border:1px dashed #2a354d;border-radius:10px;">
          Ask the AI on the left (e.g. <em>"Give me 10 Christmas subjects under 45 chars"</em>) or click a Saved Prompt / Quick Chip.
        </div>`;
        syncFooterAndHeader();
        return;
      }

      listEl.innerHTML = opts.map((s, idx) => {
        const isChk = ch.checked.has(idx);
        const charCnt = String(s.text || '').length;
        return `<div class="air-opt-card ${isChk ? 'selected' : ''}" data-air-idx="${idx}">
          <input type="checkbox" class="air-opt-check" data-air-chk="${idx}" ${isChk ? 'checked' : ''} />
          <div style="flex:1;min-width:0;">
            <div class="air-row" style="justify-content:space-between;margin-bottom:3px;">
              <div class="air-row" style="gap:6px;">
                <span class="air-opt-num">#${idx + 1}</span>
                <span class="air-badge">${escHtml(s.angle || 'AI')}</span>
                <span style="font-size:11px;color:#64748b;">${charCnt} chars</span>
              </div>
              <div class="air-row" style="gap:4px;">
                <button type="button" class="ec-btn-small" data-air-copy="${idx}">Copy</button>
                <button type="button" class="ec-btn-small" data-air-toconv="${idx}">📝 Converter</button>
                <button type="button" class="etm-apply-inline" data-air-apply="${idx}" style="padding:3px 9px;font-size:11.5px;">✓ Apply</button>
              </div>
            </div>
            <div class="air-sug-text" style="margin:3px 0 2px;font-size:13.8px;">${escHtml(s.text)}</div>
            ${s.why ? `<div class="air-sug-why">${escHtml(s.why)}</div>` : ''}
          </div>
        </div>`;
      }).join('');

      listEl.querySelectorAll('.air-opt-card').forEach(card => {
        card.addEventListener('click', (e) => {
          if (e.target.closest('button') || e.target.closest('input.air-opt-check')) return;
          const idx = Number(card.getAttribute('data-air-idx'));
          if (ch.checked.has(idx)) ch.checked.delete(idx);
          else ch.checked.add(idx);
          _airRenderHeaderOptions();
        });
      });
      listEl.querySelectorAll('input.air-opt-check').forEach(cb => {
        cb.addEventListener('change', () => {
          const idx = Number(cb.getAttribute('data-air-chk'));
          if (cb.checked) ch.checked.add(idx);
          else ch.checked.delete(idx);
          _airRenderHeaderOptions();
        });
      });
      listEl.querySelectorAll('[data-air-copy]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const i = Number(btn.getAttribute('data-air-copy'));
          if (await copySafe(opts[i]?.text || '')) { flashButtonCopied(btn); showToast('Copied option'); }
        });
      });
      listEl.querySelectorAll('[data-air-toconv]').forEach(btn => {
        btn.addEventListener('click', () => {
          const i = Number(btn.getAttribute('data-air-toconv'));
          const val = opts[i]?.text || '';
          _headerTarget = (_airTarget === 'from_name') ? 'from_name' : 'subject';
          const ecIn = document.getElementById('ec-input');
          if (ecIn) ecIn.value = val;
          switchTab('tab-converter');
          showToast('Loaded into Tag-Safe Subject Converter');
        });
      });
      listEl.querySelectorAll('[data-air-apply]').forEach(btn => {
        btn.addEventListener('click', () => {
          const i = Number(btn.getAttribute('data-air-apply'));
          const val = opts[i]?.text || '';
          if (!val) return;
          applyResultAndClose(val, { tab: 'tab-ai-rephrase', variant: `ai-studio-${_airTier}`, isRfc2047: false, applyTarget: _airTarget });
        });
      });
      syncFooterAndHeader();
    }

    function _airApplySelectedHeaderOptions() {
      const sel = _airSelectedOptionsList();
      if (!sel.length) {
        showToast('Select at least one option first');
        return;
      }
      if (sel.length === 1) {
        applyResultAndClose(sel[0], { tab: 'tab-ai-rephrase', variant: `ai-studio-${_airTier}`, isRfc2047: false, applyTarget: _airTarget });
        return;
      }
      // Multiple selected: copy all lines to clipboard AND pass joined lines (single-line inputs automatically take line 1 or full value)
      const joined = sel.join('\n');
      copySafe(joined);
      const isSingleInput = Boolean(
        document.getElementById(_airTarget === 'from_name' ? 'send-from-name' : 'send-subject')?.tagName === 'INPUT'
        || document.getElementById('pt-subject')?.tagName === 'INPUT'
        || document.getElementById('ws-subj')?.tagName === 'INPUT'
      );
      const valToApply = isSingleInput ? sel[0] : joined;
      showToast(isSingleInput
        ? `Applied #1 to ${targetDisplayLabel(_airTarget)} & copied all ${sel.length} lines to clipboard for rotation!`
        : `Applied ${sel.length} lines to ${targetDisplayLabel(_airTarget)}`);
      applyResultAndClose(valToApply, { tab: 'tab-ai-rephrase', variant: `ai-studio-${_airTier}`, isRfc2047: false, applyTarget: _airTarget, multiOptions: sel });
    }

    // ---- Saved Prompts Library ----
    async function loadAirSavedPrompts(force) {
      if (_airPromptsLoaded && !force) {
        renderAirSavedPromptsUi();
        return;
      }
      try {
        const res = await _airApiReq('GET', '/prompts');
        _airSavedPrompts = Array.isArray(res?.prompts) ? res.prompts : [];
        _airPromptsLoaded = true;
      } catch (_e) {
        _airSavedPrompts = [];
      }
      renderAirSavedPromptsUi();
    }

    function renderAirSavedPromptsUi() {
      const cntEl = document.getElementById('air-prompts-count');
      if (cntEl) cntEl.textContent = String(_airSavedPrompts.length);

      // Quick bar chips filtered for active target (pinned first, max 8)
      const chipsEl = document.getElementById('air-saved-quick-chips');
      if (chipsEl) {
        const relevant = _airSavedPrompts.filter(p => p.target === _airTarget || p.target === 'all');
        if (!relevant.length) {
          chipsEl.innerHTML = `<span style="font-size:11.5px;color:#64748b;">No saved prompts for ${escHtml(targetDisplayLabel(_airTarget))} yet — type any prompt and click <b>💾 Save Prompt</b>.</span>`;
        } else {
          chipsEl.innerHTML = relevant.slice(0, 8).map(p => `
            <span class="air-saved-chip" data-sp-load="${p.id}" title="${escHtml(p.prompt)}">
              <span class="air-chip-title">${p.is_pinned ? '📌 ' : ''}${escHtml(p.title)}</span>
              <span class="air-chip-run" data-sp-run="${p.id}" title="Run immediately">▶</span>
            </span>
          `).join('');
          chipsEl.querySelectorAll('[data-sp-load]').forEach(chip => {
            chip.addEventListener('click', (e) => {
              const runBtn = e.target.closest('[data-sp-run]');
              const pid = Number(chip.getAttribute('data-sp-load'));
              const item = _airSavedPrompts.find(x => Number(x.id) === pid);
              if (!item) return;
              if (item.model_tier === 'fast' || item.model_tier === 'smart') setAirTier(item.model_tier);
              const inp = document.getElementById('air-prompt-input');
              if (inp) { inp.value = item.prompt; inp.focus(); }
              if (runBtn) {
                sendAirChatMessage(item.prompt, item.id);
              } else {
                showToast(`Loaded "${item.title}" — edit or click ✨ Send`);
              }
            });
          });
        }
      }

      // Full library grid inside drawer
      const gridEl = document.getElementById('air-sp-grid');
      if (!gridEl) return;
      const q = (document.getElementById('air-sp-search')?.value || '').trim().toLowerCase();
      const filt = document.getElementById('air-sp-filter')?.value || 'all_view';
      const filtered = _airSavedPrompts.filter(p => {
        if (filt !== 'all_view' && p.target !== filt) return false;
        if (q && !(`${p.title} ${p.prompt}`.toLowerCase().includes(q))) return false;
        return true;
      });
      if (!filtered.length) {
        gridEl.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:18px;color:#64748b;font-size:12px;">No saved prompts match your filter.</div>';
        return;
      }
      const tgtBadge = (t) => t === 'body' ? '📧 Body' : (t === 'subject' ? '📝 Subject' : (t === 'from_name' ? '👤 FromName' : '🌐 All'));
      gridEl.innerHTML = filtered.map(p => `
        <div class="air-saved-item" data-sp-card="${p.id}">
          <div class="air-saved-item-head">
            <span class="air-saved-item-title" title="${escHtml(p.title)}">${p.is_pinned ? '📌 ' : ''}${escHtml(p.title)}</span>
            <span class="air-badge" style="font-size:10px;">${tgtBadge(p.target)}</span>
          </div>
          <div class="air-saved-item-body">${escHtml(p.prompt)}</div>
          <div class="air-row" style="justify-content:space-between;margin-top:auto;padding-top:4px;">
            <span style="font-size:10.5px;color:#64748b;">${p.model_tier === 'fast' ? '⚡ Fast' : '🧠 Smart'} · used ${Number(p.use_count || 0)}×</span>
            <div class="air-row" style="gap:4px;">
              <button type="button" class="etm-apply-inline" style="padding:2px 8px;font-size:11px;" data-sp-card-run="${p.id}">▶ Run</button>
              <button type="button" class="ec-btn-small" style="padding:2px 7px;font-size:11px;" data-sp-card-load="${p.id}">Load</button>
              <button type="button" class="ec-btn-small" style="padding:2px 6px;font-size:11px;" data-sp-card-edit="${p.id}" title="Edit">✎</button>
              <button type="button" class="ec-btn-small" style="padding:2px 6px;font-size:11px;color:#f87171;" data-sp-card-del="${p.id}" title="Delete">🗑</button>
            </div>
          </div>
        </div>
      `).join('');

      gridEl.querySelectorAll('[data-sp-card-run]').forEach(b => b.addEventListener('click', () => {
        const item = _airSavedPrompts.find(x => Number(x.id) === Number(b.getAttribute('data-sp-card-run')));
        if (!item) return;
        if (item.target !== 'all' && item.target !== _airTarget) {
          _airTarget = item.target;
          window._etmSyncAir(false);
        }
        if (item.model_tier === 'fast' || item.model_tier === 'smart') setAirTier(item.model_tier);
        const dr = document.getElementById('air-saved-drawer');
        if (dr) dr.hidden = true;
        const inp = document.getElementById('air-prompt-input');
        if (inp) inp.value = item.prompt;
        sendAirChatMessage(item.prompt, item.id);
      }));
      gridEl.querySelectorAll('[data-sp-card-load]').forEach(b => b.addEventListener('click', () => {
        const item = _airSavedPrompts.find(x => Number(x.id) === Number(b.getAttribute('data-sp-card-load')));
        if (!item) return;
        if (item.target !== 'all' && item.target !== _airTarget) {
          _airTarget = item.target;
          window._etmSyncAir(false);
        }
        if (item.model_tier === 'fast' || item.model_tier === 'smart') setAirTier(item.model_tier);
        const inp = document.getElementById('air-prompt-input');
        if (inp) { inp.value = item.prompt; inp.focus(); }
        const dr = document.getElementById('air-saved-drawer');
        if (dr) dr.hidden = true;
        showToast(`Loaded "${item.title}"`);
      }));
      gridEl.querySelectorAll('[data-sp-card-edit]').forEach(b => b.addEventListener('click', () => {
        const item = _airSavedPrompts.find(x => Number(x.id) === Number(b.getAttribute('data-sp-card-edit')));
        if (!item) return;
        openSavedPromptForm(item);
      }));
      gridEl.querySelectorAll('[data-sp-card-del]').forEach(b => b.addEventListener('click', async () => {
        const pid = Number(b.getAttribute('data-sp-card-del'));
        const item = _airSavedPrompts.find(x => Number(x.id) === pid);
        if (!item || !confirm(`Delete saved prompt "${item.title}"?`)) return;
        try {
          await _airApiReq('DELETE', `/prompts/${pid}`);
          _airSavedPrompts = _airSavedPrompts.filter(x => Number(x.id) !== pid);
          renderAirSavedPromptsUi();
          showToast('Saved prompt deleted');
        } catch (err) {
          showToast('Delete failed: ' + (err.message || err));
        }
      }));
    }

    function openSavedPromptForm(item) {
      const form = document.getElementById('air-sp-form');
      if (!form) return;
      form.hidden = false;
      document.getElementById('air-sp-edit-id').value = item ? String(item.id) : '';
      document.getElementById('air-sp-title').value = item ? String(item.title || '') : '';
      document.getElementById('air-sp-target').value = item ? String(item.target || 'all') : _airTarget;
      document.getElementById('air-sp-tier').value = item ? String(item.model_tier || 'smart') : _airTier;
      document.getElementById('air-sp-pinned').checked = item ? Boolean(item.is_pinned) : true;
      document.getElementById('air-sp-text').value = item ? String(item.prompt || '') : (document.getElementById('air-prompt-input')?.value || '');
      document.getElementById('air-sp-title')?.focus();
    }

    function setAirTier(tier) {
      _airTier = (tier === 'fast') ? 'fast' : 'smart';
      try { localStorage.setItem('etm_air_tier', _airTier); } catch (_e) {}
      _overlay.querySelectorAll('[data-air-tier]').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-air-tier') === _airTier);
      });
    }

    function setAirEditScope(scope) {
      _airEditScope = (scope === 'full_design' || scope === 'copy_only') ? scope : 'auto';
      _overlay.querySelectorAll('[data-air-scope]').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-air-scope') === _airEditScope);
      });
    }

    function loadAirInputFromSession(tgt, resetChat) {
      const raw = initialValForTarget(tgt) || '';
      const clean = (tgt === 'body') ? raw : stripStyledFontsToPlain(decodeRfc2047(raw));
      if (tgt === 'body') {
        const srcEl = document.getElementById('air-input');
        const outEl = document.getElementById('air-body-out');
        if (srcEl) srcEl.value = clean;
        if (resetChat || !_airLastHtml) {
          _airLastHtml = clean;
          if (outEl) outEl.value = clean;
          _airChats.body.original = clean;
          _airChats.body.revisions = clean ? [clean] : [];
          _airChats.body.revIdx = clean ? 0 : -1;
          if (resetChat) _airChats.body.history = [];
        }
        _airRefreshBodyPreview(_airLastHtml || clean);
      } else {
        const hdrEl = document.getElementById('air-hdr-input');
        if (hdrEl) hdrEl.value = clean;
        const lbl = document.getElementById('air-input-label');
        if (lbl) lbl.textContent = `Current ${targetDisplayLabel(tgt)}`;
        _airChats[tgt].original = clean;
        if (resetChat) {
          _airChats[tgt].history = [];
          _airChats[tgt].options = [];
          _airChats[tgt].checked = new Set();
        }
      }
      updateAirDetectedTags();
    }

    window._etmResetAirSession = function () {
      _airChats.body = { history: [], revisions: [], revIdx: -1, original: '' };
      _airChats.subject = { history: [], options: [], checked: new Set(), original: '' };
      _airChats.from_name = { history: [], options: [], checked: new Set(), original: '' };
      _airLastHtml = '';
      _airLastSelectedText = '';
    };

    window._etmSyncAir = function syncAiRephraserUi(reloadInput) {
      _overlay.querySelectorAll('[data-air-target]').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-air-target') === _airTarget);
      });
      setAirTier(_airTier);
      setAirEditScope(_airEditScope);
      const scopeWrap = document.getElementById('air-scope-wrap');
      if (scopeWrap) scopeWrap.hidden = (_airTarget !== 'body');
      const rBody = document.getElementById('air-right-body');
      const rHdr = document.getElementById('air-right-header');
      if (rBody) rBody.style.display = (_airTarget === 'body') ? 'flex' : 'none';
      if (rHdr) rHdr.hidden = (_airTarget === 'body');
      if (rHdr) rHdr.style.display = (_airTarget === 'body') ? 'none' : 'flex';

      const pInp = document.getElementById('air-prompt-input');
      if (pInp) {
        pInp.placeholder = _airTarget === 'body'
          ? "Talk to AI like ChatGPT… e.g. 'Make this creative look like a Christmas promotion with a red & gold header, keep Swedish and all [tags]'"
          : (_airTarget === 'subject'
            ? "Talk to AI… e.g. 'Give me 10 Christmas Swedish subjects under 45 chars ending with [un_8]' or 'Make #2 shorter'"
            : "Talk to AI… e.g. 'Give me 8 trustworthy friendly From Names matching this offer'");
      }
      if (reloadInput) {
        loadAirInputFromSession(_airTarget, true);
      } else {
        updateAirDetectedTags();
      }
      _airRenderQuickChips();
      _airRenderChatLog(false);
      _airSyncUndoBtn();
      if (_airTarget === 'body') {
        _airRefreshBodyPreview(document.getElementById('air-body-out')?.value || _airLastHtml || document.getElementById('air-input')?.value || '');
      } else {
        _airRenderHeaderOptions();
      }
      loadAirSavedPrompts(false);
      syncFooterAndHeader();
    };

    async function sendAirChatMessage(promptOverride, promptId) {
      if (_airBusy) return;
      const inp = document.getElementById('air-prompt-input');
      const message = String(promptOverride !== undefined ? promptOverride : (inp?.value || '')).trim();
      const statusEl = document.getElementById('air-status');
      const runBtn = document.getElementById('air-run-btn');
      if (!message) {
        if (statusEl) statusEl.textContent = 'Type a prompt first (or click a Saved Prompt / Quick Chip).';
        inp?.focus();
        return;
      }

      const ch = _airCurChat();
      const curContent = _airCurrentSourceText();
      const origContent = ch.original || curContent;
      const historyForApi = (ch.history || []).slice(-10).map(h => ({ role: h.role, content: h.content }));

      ch.history.push({ role: 'user', content: message });
      if (inp && promptOverride === undefined) inp.value = '';
      _airBusy = true;
      if (runBtn) { runBtn.disabled = true; runBtn.textContent = '⏳ Thinking…'; }
      if (statusEl) statusEl.textContent = _airTier === 'fast' ? 'Fast AI working…' : 'Smart Pro AI crafting…';
      _airRenderChatLog(true);

      try {
        const ctx = _session?.context || {};
        const payload = {
          target: _airTarget,
          message,
          current_content: curContent,
          original_content: origContent,
          history: historyForApi,
          model_tier: _airTier,
          edit_scope: _airEditScope,
          prompt_id: promptId || null,
          context: {
            subject: ctx.subject || document.getElementById('air-hdr-input')?.value || '',
            from_name: ctx.fromName || '',
            body: (_airTarget === 'body') ? '' : (ctx.body || document.getElementById('air-input')?.value || ''),
          },
        };
        const data = await _airApiReq('POST', '/studio-chat', payload);
        if (promptId) {
          const sp = _airSavedPrompts.find(x => Number(x.id) === Number(promptId));
          if (sp) sp.use_count = Number(sp.use_count || 0) + 1;
          renderAirSavedPromptsUi();
        }

        if (_airTarget === 'body') {
          const newHtml = String(data.html || '').trim();
          if (newHtml) {
            if (_airChats.body.revIdx < _airChats.body.revisions.length - 1) {
              _airChats.body.revisions = _airChats.body.revisions.slice(0, _airChats.body.revIdx + 1);
            }
            _airChats.body.revisions.push(newHtml);
            _airChats.body.revIdx = _airChats.body.revisions.length - 1;
            _airLastHtml = newHtml;
            const outTa = document.getElementById('air-body-out');
            if (outTa) outTa.value = newHtml;
            _airRefreshBodyPreview(newHtml);
            if (_airBodyView === 'source') setAirBodyView('preview');
          }
          ch.history.push({
            role: 'assistant',
            content: data.reply || 'Updated your creative.',
            changes: data.changes || [],
            model: data.model || '',
            revIdx: _airChats.body.revIdx,
          });
          updateAirDetectedTags(data.missing_tags || []);
          _airSyncUndoBtn();
        } else {
          const opts = Array.isArray(data.options) ? data.options : [];
          ch.options = opts;
          ch.checked = new Set(opts.length ? [0] : []);
          const numberedSummary = opts.slice(0, 12).map((o, i) => `#${i + 1}: ${o.text}`).join('\n');
          ch.history.push({
            role: 'assistant',
            content: (data.reply || `Generated ${opts.length} options.`) + (numberedSummary ? `\n${numberedSummary}` : ''),
            model: data.model || '',
          });
          _airRenderHeaderOptions();
        }
        _airRenderChatLog(false);
        if (statusEl) statusEl.textContent = `✓ Done (${data.model || _airTier})`;
        syncFooterAndHeader();
      } catch (err) {
        ch.history.push({ role: 'assistant', content: `⚠️ Error: ${err.message || err}` });
        _airRenderChatLog(false);
        if (statusEl) statusEl.innerHTML = `<span style="color:#f87171;">Error: ${escHtml(err.message || err)}</span>`;
      } finally {
        _airBusy = false;
        if (runBtn) { runBtn.disabled = false; runBtn.textContent = '✨ Send to AI'; }
      }
    }

    // Bind Target / Tier / Scope / View tabs
    _overlay.querySelectorAll('[data-air-target]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextT = btn.getAttribute('data-air-target') || 'body';
        if (nextT === _airTarget) return;
        _airTarget = nextT;
        const needInit = !_airChats[_airTarget].original && _airChats[_airTarget].history.length === 0;
        window._etmSyncAir(needInit);
      });
    });
    _overlay.querySelectorAll('[data-air-tier]').forEach(btn => {
      btn.addEventListener('click', () => setAirTier(btn.getAttribute('data-air-tier')));
    });
    _overlay.querySelectorAll('[data-air-scope]').forEach(btn => {
      btn.addEventListener('click', () => setAirEditScope(btn.getAttribute('data-air-scope')));
    });
    _overlay.querySelectorAll('[data-air-bview]').forEach(btn => {
      btn.addEventListener('click', () => setAirBodyView(btn.getAttribute('data-air-bview')));
    });

    // Reload, Undo, Reset Chat
    document.getElementById('air-reload-btn')?.addEventListener('click', () => {
      loadAirInputFromSession(_airTarget, true);
      _airRenderChatLog(false);
      if (_airTarget !== 'body') _airRenderHeaderOptions();
      _airSyncUndoBtn();
      syncFooterAndHeader();
      showToast(`Reloaded ${targetDisplayLabel(_airTarget)} from Send Page`);
    });
    document.getElementById('air-undo-btn')?.addEventListener('click', () => {
      if (_airTarget !== 'body' || _airChats.body.revIdx <= 0) return;
      _airChats.body.revIdx -= 1;
      const prev = _airChats.body.revisions[_airChats.body.revIdx] || '';
      _airLastHtml = prev;
      const outTa = document.getElementById('air-body-out');
      if (outTa) outTa.value = prev;
      _airRefreshBodyPreview(prev);
      _airSyncUndoBtn();
      updateAirDetectedTags();
      syncFooterAndHeader();
      showToast(`Undid to creative v${_airChats.body.revIdx + 1}`);
    });
    document.getElementById('air-reset-chat-btn')?.addEventListener('click', () => {
      loadAirInputFromSession(_airTarget, true);
      _airRenderChatLog(false);
      if (_airTarget !== 'body') _airRenderHeaderOptions();
      _airSyncUndoBtn();
      syncFooterAndHeader();
      showToast('Chat reset to original');
    });

    // Prompt input & Send
    document.getElementById('air-run-btn')?.addEventListener('click', () => sendAirChatMessage());
    document.getElementById('air-prompt-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendAirChatMessage();
      }
    });

    // Live sync when editing Body Source / Body Code / Header Input manually
    document.getElementById('air-input')?.addEventListener('input', (e) => {
      const val = e.target.value || '';
      _airChats.body.original = val;
      if (_airChats.body.history.length === 0) {
        _airLastHtml = val;
        const outTa = document.getElementById('air-body-out');
        if (outTa) outTa.value = val;
        _airRefreshBodyPreview(val);
      }
      updateAirDetectedTags();
      syncFooterAndHeader();
    });
    document.getElementById('air-body-out')?.addEventListener('input', (e) => {
      _airLastHtml = e.target.value || '';
      _airRefreshBodyPreview(_airLastHtml);
      updateAirDetectedTags();
      syncFooterAndHeader();
    });
    document.getElementById('air-hdr-input')?.addEventListener('input', () => {
      updateAirDetectedTags();
      syncFooterAndHeader();
    });

    // Body output actions
    document.getElementById('air-copy-body')?.addEventListener('click', async (e) => {
      const val = document.getElementById('air-body-out')?.value || _airLastHtml || document.getElementById('air-input')?.value || '';
      if (await copySafe(val)) { flashButtonCopied(e.currentTarget); showToast('Copied HTML'); }
    });
    document.getElementById('air-to-injector')?.addEventListener('click', () => {
      const val = document.getElementById('air-body-out')?.value || _airLastHtml || document.getElementById('air-input')?.value || '';
      const ti = document.getElementById('ti-input');
      if (ti && val) ti.value = val;
      switchTab('tab-injector');
      showToast('Loaded AI HTML into Tag Injector');
    });
    document.getElementById('air-apply-body')?.addEventListener('click', () => {
      const val = document.getElementById('air-body-out')?.value || _airLastHtml || document.getElementById('air-input')?.value || '';
      if (!val) return;
      applyResultAndClose(val, { tab: 'tab-ai-rephrase', variant: `ai-studio-${_airTier}`, isRfc2047: false, applyTarget: 'body' });
    });

    // Subject / FromName multi-option bar actions
    document.getElementById('air-opt-sel-all')?.addEventListener('click', () => {
      const ch = _airChats[_airTarget];
      if (!ch || !ch.options) return;
      ch.checked = new Set(ch.options.map((_, i) => i));
      _airRenderHeaderOptions();
    });
    document.getElementById('air-opt-sel-none')?.addEventListener('click', () => {
      const ch = _airChats[_airTarget];
      if (!ch) return;
      ch.checked = new Set();
      _airRenderHeaderOptions();
    });
    document.getElementById('air-opt-copy-sel')?.addEventListener('click', async (e) => {
      const sel = _airSelectedOptionsList();
      if (!sel.length) return;
      if (await copySafe(sel.join('\n'))) {
        flashButtonCopied(e.currentTarget);
        showToast(`Copied ${sel.length} option(s) to clipboard`);
      }
    });
    document.getElementById('air-opt-apply-sel')?.addEventListener('click', () => _airApplySelectedHeaderOptions());

    // Quick inline Save Current Prompt
    document.getElementById('air-save-current-btn')?.addEventListener('click', () => {
      const prText = (document.getElementById('air-prompt-input')?.value || '').trim();
      const box = document.getElementById('air-save-inline');
      if (!prText) {
        // Open full drawer new prompt form instead
        const dr = document.getElementById('air-saved-drawer');
        if (dr) dr.hidden = false;
        openSavedPromptForm(null);
        return;
      }
      if (box) {
        box.hidden = false;
        const tInp = document.getElementById('air-quick-save-title');
        if (tInp) {
          tInp.value = prText.slice(0, 48) + (prText.length > 48 ? '…' : '');
          tInp.focus();
          tInp.select();
        }
      }
    });
    document.getElementById('air-quick-save-cancel')?.addEventListener('click', () => {
      const box = document.getElementById('air-save-inline');
      if (box) box.hidden = true;
    });
    document.getElementById('air-quick-save-go')?.addEventListener('click', async () => {
      const prText = (document.getElementById('air-prompt-input')?.value || '').trim();
      const title = (document.getElementById('air-quick-save-title')?.value || '').trim();
      const pinned = Boolean(document.getElementById('air-quick-save-pin')?.checked);
      if (!prText) return;
      try {
        const res = await _airApiReq('POST', '/prompts', {
          title: title || prText.slice(0, 50),
          prompt: prText,
          target: _airTarget,
          model_tier: _airTier,
          is_pinned: pinned,
        });
        if (res && res.prompt) {
          _airSavedPrompts.unshift(res.prompt);
          renderAirSavedPromptsUi();
        }
        const box = document.getElementById('air-save-inline');
        if (box) box.hidden = true;
        showToast('Saved prompt to shared library!');
      } catch (err) {
        showToast('Save failed: ' + (err.message || err));
      }
    });

    // Saved Prompts Library Drawer controls
    document.getElementById('air-prompts-toggle')?.addEventListener('click', () => {
      const dr = document.getElementById('air-saved-drawer');
      if (!dr) return;
      dr.hidden = !dr.hidden;
      if (!dr.hidden) loadAirSavedPrompts(true);
    });
    document.getElementById('air-open-new-prompt')?.addEventListener('click', () => {
      const dr = document.getElementById('air-saved-drawer');
      if (dr) dr.hidden = false;
      loadAirSavedPrompts(false);
      openSavedPromptForm(null);
    });
    document.getElementById('air-sp-close-btn')?.addEventListener('click', () => {
      const dr = document.getElementById('air-saved-drawer');
      if (dr) dr.hidden = true;
    });
    document.getElementById('air-sp-add-btn')?.addEventListener('click', () => openSavedPromptForm(null));
    document.getElementById('air-sp-cancel-form')?.addEventListener('click', () => {
      const f = document.getElementById('air-sp-form');
      if (f) f.hidden = true;
    });
    document.getElementById('air-sp-search')?.addEventListener('input', () => renderAirSavedPromptsUi());
    document.getElementById('air-sp-filter')?.addEventListener('change', () => renderAirSavedPromptsUi());
    document.getElementById('air-sp-save-form')?.addEventListener('click', async () => {
      const editId = document.getElementById('air-sp-edit-id')?.value || '';
      const payload = {
        title: (document.getElementById('air-sp-title')?.value || '').trim(),
        target: document.getElementById('air-sp-target')?.value || 'all',
        model_tier: document.getElementById('air-sp-tier')?.value || 'smart',
        is_pinned: Boolean(document.getElementById('air-sp-pinned')?.checked),
        prompt: (document.getElementById('air-sp-text')?.value || '').trim(),
      };
      if (!payload.prompt) { showToast('Prompt text is required'); return; }
      try {
        if (editId) {
          const res = await _airApiReq('PUT', `/prompts/${Number(editId)}`, payload);
          if (res && res.prompt) {
            const idx = _airSavedPrompts.findIndex(x => Number(x.id) === Number(editId));
            if (idx !== -1) _airSavedPrompts[idx] = res.prompt;
          }
          showToast('Prompt updated!');
        } else {
          const res = await _airApiReq('POST', '/prompts', payload);
          if (res && res.prompt) _airSavedPrompts.unshift(res.prompt);
          showToast('Prompt saved!');
        }
        const f = document.getElementById('air-sp-form');
        if (f) f.hidden = true;
        renderAirSavedPromptsUi();
      } catch (err) {
        showToast('Save failed: ' + (err.message || err));
      }
    });

        // Global shortcuts while modal is open
    document.addEventListener('keydown', (e) => {
      if (!_overlay || _overlay.hidden) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (_activeTab === 'tab-injector') runTagInjector();
        else if (_activeTab === 'tab-converter') runSubjectConvert();
        else if (_activeTab === 'tab-entities') runHomoglyphMixer();
        else if (_activeTab === 'tab-ai-rephrase') document.getElementById('air-run-btn')?.click();
      }
    });
  }

  /* ============================================================
     PUBLIC API
     ============================================================ */
  window.EmailToolsModal = {
    open(opts = {}) {
      ensureModalDom();
      stopAutoRandom();

      const target = opts.target || 'body';
      const label = opts.label || targetDisplayLabel(target);
      const initialVal = String(opts.initialValue ?? '');
      const ctx = opts.context || {};

      _session = {
        target,
        label,
        initialValue: initialVal,
        context: ctx,
        undoKey: opts.undoKey || undoKeyForTarget(target),
        onApply: opts.onApply,
      };

      _headerTarget = target === 'from_name' ? 'from_name' : 'subject';
      _airTarget = (target === 'body' || target === 'from_name' || target === 'subject') ? target : 'body';
      _airLastHtml = '';
      _airLastSelectedText = '';
      const _airOut = document.getElementById('air-body-out'); if (_airOut) _airOut.value = '';
      const _airFr = document.getElementById('air-body-preview'); if (_airFr) _airFr.srcdoc = '';
      const _airDr = document.getElementById('air-saved-drawer'); if (_airDr) _airDr.hidden = true;
      if (typeof window._etmResetAirSession === 'function') window._etmResetAirSession();
      if (typeof window._etmSyncAir === 'function') window._etmSyncAir(true);
      _selectedEcId = 'ec-qpMix';

      const ecInput = document.getElementById('ec-input');
      const tiInput = document.getElementById('ti-input');
      const hmInput = document.getElementById('hm-input');

      if (target === 'body') {
        tiInput.value = initialVal;
        hmInput.value = initialVal;
        const rawSubj = ctx.subject || '';
        ecInput.value = stripStyledFontsToPlain(decodeRfc2047(rawSubj));
      } else {
        ecInput.value = stripStyledFontsToPlain(decodeRfc2047(initialVal));
        tiInput.value = ctx.body || '';
        hmInput.value = ctx.body || stripStyledFontsToPlain(decodeRfc2047(initialVal));
      }

      const startTab = opts.initialTab || (target === 'body' ? 'tab-injector' : 'tab-converter');
      _overlay.hidden = false;
      switchTab(startTab);

      setTimeout(() => {
        if (startTab === 'tab-converter') ecInput?.focus();
        else if (startTab === 'tab-injector') tiInput?.focus();
        else hmInput?.focus();
      }, 30);
    },
    close: closeModal,
  };
})();
