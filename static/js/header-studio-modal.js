/* =====================================================================
   Header Studio v2 — Intelligent ISP Header Classifier, Dynamic App-Tag
   Replacement Engine, RFC 5322 Split Header/Body, & Side-by-Side Diff
   Reuses ONLY real Main App dynamic tags from production_test.py & tags-help.js
   ===================================================================== */
(function (root) {
  'use strict';

  const LS_CUSTOM_RULES_KEY = 'mf_hsm_custom_rules_v2';

  // -------------------------------------------------------------------
  // 1. REAL MAIN APP DYNAMIC TAG REGISTRY (from production_test.py & tags-help.js)
  //    Never invents fake tags; reuses exact existing [tag] syntax.
  // -------------------------------------------------------------------
  const APP_TAG_REGISTRY = [
    {
      group: 'Recipient',
      tags: [
        { tag: '[email]', desc: 'Recipient email address' },
        { tag: '[to]', desc: 'Recipient email address (alias)' },
        { tag: '[email_user]', desc: 'Recipient mailbox before @' },
        { tag: '[to_name]', desc: 'Recipient mailbox before @ (alias)' },
        { tag: '[email_domain]', desc: 'Recipient domain after @' },
        { tag: '[email_b64]', desc: 'Recipient email Base64' },
        { tag: '[email_md5]', desc: 'Recipient email MD5 hash' },
        { tag: '[email_sha256]', desc: 'Recipient email SHA-256 hash' },
        { tag: '[first_name]', desc: 'Recipient first name' },
        { tag: '[last_name]', desc: 'Recipient last name' },
        { tag: '[full_name]', desc: 'Recipient full name' },
        { tag: '[email_id]', desc: 'Recipient email ID' },
      ],
    },
    {
      group: 'Sender & Domain',
      tags: [
        { tag: '[from_name]', desc: 'From Name field' },
        { tag: '[subject]', desc: 'Subject field' },
        { tag: '[domain]', desc: 'Sending / signing domain' },
        { tag: '[custom_domain]', desc: 'Custom / OATH2 VMTA domain' },
        { tag: '[static_domain]', desc: 'Static Domain field' },
        { tag: '[smtp_user]', desc: 'SMTP / OATH2 full mailbox (user@domain)' },
        { tag: '[return_path]', desc: 'Return-Path field' },
        { tag: '[auto_reply_mailbox]', desc: 'Auto Reply Mailbox' },
        { tag: '[rdns]', desc: 'Sending IP rDNS' },
        { tag: '[ptr]', desc: 'Sending IP PTR (alias)' },
        { tag: '[ip]', desc: 'Sending IP address' },
        { tag: '[server]', desc: 'Server name' },
        { tag: '[redirect]', desc: 'Redirect domain' },
      ],
    },
    {
      group: 'Composite Patterns (Real Tags)',
      tags: [
        { tag: '[a_7]@[domain]', desc: 'Random sender address on sending domain' },
        { tag: '[a_6]@[domain]', desc: 'Random 6-char address on sending domain' },
        { tag: 'reply_to@[domain]', desc: 'Standard Reply-To on sending domain' },
        { tag: '[a_7]@[custom_domain]', desc: 'Random sender address on custom domain' },
        { tag: '[a_7]@[static_domain]', desc: 'Random sender address on static domain' },
        { tag: '<[a_7].[n_5].[n_3].[a_3]-[email_b64]@[domain]>', desc: 'Structured Message-ID (App default)' },
        { tag: '<[uuid]@[domain]>', desc: 'UUID Message-ID on sending domain' },
        { tag: '<[hl_16].[n_10]@[domain]>', desc: 'Hex+numeric Message-ID on sending domain' },
        { tag: 'http://[domain]/[unsub]', desc: 'Unsubscribe URL on sending domain' },
        { tag: 'mailto:unsub@[domain]', desc: 'Unsubscribe mailto on sending domain' },
      ],
    },
    {
      group: 'Message & MIME',
      tags: [
        { tag: '[message_id]', desc: 'Generated <uuid@domain> Message-ID' },
        { tag: '[boundary]', desc: 'Generated MIME boundary token' },
        { tag: '[content_type]', desc: 'Content Type dropdown value' },
        { tag: '[charset]', desc: 'Charset dropdown value' },
        { tag: '[content_transfer_encoding]', desc: 'Transfer Encoding dropdown value' },
      ],
    },
    {
      group: 'Date & Time',
      tags: [
        { tag: '[mail_date]', desc: 'RFC 2822 header date (now)' },
        { tag: '[mail_date_-30s]', desc: 'RFC 2822 date (-30 seconds)' },
        { tag: '[mail_date_-1m]', desc: 'RFC 2822 date (-1 minute)' },
        { tag: '[mail_date_-2m]', desc: 'RFC 2822 date (-2 minutes)' },
        { tag: '[mail_date_-5m]', desc: 'RFC 2822 date (-5 minutes)' },
        { tag: '[mail_date_-1m_-4m]', desc: 'RFC 2822 random jitter (-1m to -4m)' },
        { tag: '[mail_date_utc]', desc: 'RFC 2822 date in UTC (+0000)' },
        { tag: '[mail_date_-2m_-0500]', desc: 'RFC 2822 date (-2m, -0500 TZ)' },
        { tag: '[date]', desc: 'Short readable date' },
        { tag: '[date_iso]', desc: 'ISO date YYYY-MM-DD' },
        { tag: '[datetime]', desc: 'Numeric date & time' },
        { tag: '[timestamp]', desc: 'Unix timestamp (seconds)' },
        { tag: '[year]', desc: '4-digit year' },
        { tag: '[greeting]', desc: 'Time-of-day greeting' },
      ],
    },
    {
      group: 'IDs & Randomization',
      tags: [
        { tag: '[uuid]', desc: 'Unique UUIDv4 per email' },
        { tag: '[order_id]', desc: 'Random Order ID (ORD-######)' },
        { tag: '[ref_id]', desc: 'Random Ref ID (REF-########)' },
        { tag: '[a_5]', desc: 'Random 5 alpha chars' },
        { tag: '[a_7]', desc: 'Random 7 alpha chars' },
        { tag: '[al_8]', desc: 'Random 8 lowercase alpha' },
        { tag: '[an_8]', desc: 'Random 8 alphanumeric' },
        { tag: '[n_5]', desc: 'Random 5 digits' },
        { tag: '[hl_16]', desc: 'Random 16 lowercase hex' },
        { tag: '[uan_12]', desc: 'Unique 12 alphanumeric' },
        { tag: '[uhl_16]', desc: 'Unique 16 lowercase hex' },
        { tag: '[placeholder1]', desc: 'Custom Placeholder #1' },
      ],
    },
    {
      group: 'Tracking & Unsubscribe Links',
      tags: [
        { tag: '[unsub]', desc: 'Unsubscribe link token' },
        { tag: '[optout]', desc: 'Opt-out link token' },
        { tag: '[url]', desc: 'Click tracking token' },
        { tag: '[open]', desc: 'Open tracking token' },
        { tag: '[short_unsub]', desc: 'Short unsubscribe URL' },
        { tag: '[short_optout]', desc: 'Short opt-out URL' },
        { tag: '[short_url]', desc: 'Short click URL' },
        { tag: '[short_open]', desc: 'Short open URL' },
      ],
    },
  ];

  // Static known single-tag set (lowercase) matching production_test.py + tags-help.js
  const KNOWN_STATIC_TAGS = new Set([
    '[email]', '[to]', '[email_user]', '[to_name]', '[email_domain]',
    '[email_b64]', '[email_md5]', '[email_sha256]', '[email_id]',
    '[first_name]', '[last_name]', '[full_name]', '[firstname]', '[lastname]', '[fname]', '[lname]',
    '[from_name]', '[fromname]', '[subject]', '[domain]', '[dom]',
    '[custom_domain]', '[static_domain]', '[smtp_user]', '[return_path]',
    '[auto_reply_mailbox]', '[rdns]', '[ptr]', '[ip]', '[server]', '[redirect]', '[negative]',
    '[message_id]', '[boundary]', '[content_type]', '[charset]', '[content_transfer_encoding]',
    '[mail_date]', '[date]', '[date_num]', '[date_slash]', '[date_us]', '[date_iso]',
    '[date_short]', '[date_long]', '[date_full]', '[time]', '[time_sec]', '[time_12]',
    '[datetime]', '[year]', '[month]', '[month_short]', '[month_num]',
    '[day]', '[day_short]', '[day_num]', '[tomorrow]', '[tomorrow_num]', '[next_week]',
    '[timestamp]', '[greeting]', '[uuid]', '[order_id]', '[ref_id]',
    '[unsub]', '[optout]', '[url]', '[open]',
    '[short_unsub]', '[short_optout]', '[short_url]', '[short_open]',
  ]);

  const MAIL_DATE_TAG_RE = /^\[mail_date(?:_[+-]\d+[smhd])?(?:_[+-]\d+[smhd])?(?:_utc|_[+-]\d{4})?\]$/i;
  const RAND_TAG_RE = /^\[u?(?:anl|anu|al|au|an|hl|hu|sp|sca|a|n)_\d+(?:_\d+)?\]$/i;
  const PLACEHOLDER_TAG_RE = /^\[placeholder\d+\]$/i;
  const ANY_BRACKET_TAG_RE = /\[[A-Za-z][A-Za-z0-9_+-]{1,40}\]/g;

  function isValidAppTag(token) {
    if (!token || typeof token !== 'string') return false;
    const t = token.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) return false;
    const low = t.toLowerCase();
    return (
      KNOWN_STATIC_TAGS.has(low) ||
      MAIL_DATE_TAG_RE.test(t) ||
      RAND_TAG_RE.test(t) ||
      PLACEHOLDER_TAG_RE.test(t)
    );
  }

  function extractAppTags(text) {
    const out = [];
    if (!text) return out;
    const matches = String(text).match(ANY_BRACKET_TAG_RE) || [];
    for (const m of matches) {
      if (isValidAppTag(m)) out.push(m);
    }
    return out;
  }

  function containsAppTag(text) {
    return extractAppTags(text).length > 0;
  }

  function validateReplacementTemplate(tpl) {
    const s = String(tpl || '').trim();
    if (!s) return { ok: false, error: 'Replacement template cannot be empty.' };
    const found = extractAppTags(s);
    const allBracketed = s.match(ANY_BRACKET_TAG_RE) || [];
    const invalid = allBracketed.filter((m) => !isValidAppTag(m));
    if (invalid.length > 0) {
      return {
        ok: false,
        error: `Unsupported tag(s): ${invalid.join(', ')}. Use only existing app tags (e.g. [email], [from_name], [domain], [subject], [mail_date]).`,
      };
    }
    if (found.length === 0) {
      return {
        ok: false,
        error: 'Replacement must include at least one supported app tag (e.g. [email], [domain], [from_name]).',
      };
    }
    return { ok: true, tags: found };
  }

  // -------------------------------------------------------------------
  // 2. RFC 5322 SPLIT HEADER FROM BODY ENGINE
  //    - Uses first empty line (CRLF or LF) as standard RFC 5322 separator.
  //    - Secondary fallback auto-detection for inconsistent formatting.
  //    - Slices original text by exact character offsets to preserve bytes,
  //      HTML, MIME boundaries, encoding headers, and multipart subparts.
  //    - Never mistakes MIME part headers inside the body for main headers.
  // -------------------------------------------------------------------
  const URL_SCHEME_NAMES = new Set([
    'http', 'https', 'mailto', 'ftp', 'ftps', 'tel', 'data', 'javascript',
    'cid', 'mid', 'file', 'about', 'blob', 'ws', 'wss', 'urn', 'sms',
  ]);

  const RECOGNIZED_EMAIL_HEADERS = new Set([
    'from', 'to', 'cc', 'bcc', 'subject', 'date', 'message-id', 'reply-to',
    'sender', 'return-path', 'delivered-to', 'received', 'mime-version',
    'content-type', 'content-transfer-encoding', 'dkim-signature',
    'authentication-results', 'received-spf', 'arc-seal', 'arc-message-signature',
    'arc-authentication-results', 'list-unsubscribe', 'list-id', 'in-reply-to',
    'references', 'precedence', 'importance', 'user-agent', 'x-mailer',
    'x-originating-ip', 'x-received', 'x-priority', 'x-google-dkim-signature',
    'x-microsoft-antispam', 'x-forefront-antispam-report', 'feedback-id',
  ]);

  const RFC5322_HDR_LINE_RE = /^([!#$%&'*+\-.^_`|~0-9A-Za-z]+):(.*)$/;
  const HTML_START_RE = /^\s*(?:<!DOCTYPE\b|<html\b|<head\b|<body\b|<meta\b|<style\b|<title\b|<table\b|<div\b|<p\b|<span\b|<center\b|<img\b|<a\b|<!--|<\?xml\b)/i;
  const MIME_PREAMBLE_RE = /^\s*This is a multi-?part message in MIME format\b/i;

  function isValidHeaderFieldName(name) {
    if (!name || name.length > 78) return false;
    const low = name.toLowerCase();
    if (URL_SCHEME_NAMES.has(low)) return false;
    if (/^\d+$/.test(name)) return false; // pure numbers like "12:30"
    return /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name);
  }

  function scanRawLines(text) {
    // Returns array of { text, start, end, eol, nextStart } using exact indices
    const lines = [];
    const len = text.length;
    let i = 0;
    while (i < len) {
      const start = i;
      let j = i;
      while (j < len && text[j] !== '\n' && text[j] !== '\r') j++;
      const end = j;
      let eol = '';
      if (j < len) {
        if (text[j] === '\r' && text[j + 1] === '\n') {
          eol = '\r\n';
          j += 2;
        } else {
          eol = text[j];
          j += 1;
        }
      }
      lines.push({ text: text.slice(start, end), start, end, eol, nextStart: j });
      i = j;
    }
    return lines;
  }

  function extractBoundaryFromHeaderText(headerText) {
    if (!headerText) return '';
    // Unfold headers before checking Content-Type boundary
    const unfolded = headerText.replace(/\r?\n[ \t]+/g, ' ');
    const ctMatch = unfolded.match(/^content-type\s*:\s*([^\r\n]+)/im);
    if (!ctMatch) return '';
    const bMatch = ctMatch[1].match(/boundary\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i);
    return bMatch ? (bMatch[1] || bMatch[2] || bMatch[3] || '').trim() : '';
  }

  function extractMimeMeta(headerText, bodyText) {
    const unfolded = String(headerText || '').replace(/\r?\n[ \t]+/g, ' ');
    const ctMatch = unfolded.match(/^content-type\s*:\s*([^\r\n]+)/im);
    const cteMatch = unfolded.match(/^content-transfer-encoding\s*:\s*([^\r\n]+)/im);
    const ctVal = ctMatch ? ctMatch[1].trim() : '';
    const boundary = extractBoundaryFromHeaderText(headerText);
    const isMultipart = /multipart\//i.test(ctVal) || !!boundary;
    const csMatch = ctVal.match(/charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i);
    const charset = csMatch ? (csMatch[1] || csMatch[2] || csMatch[3] || '').trim() : '';
    const transferEncoding = cteMatch ? cteMatch[1].trim() : '';
    const hasHtml =
      /text\/html/i.test(ctVal) ||
      /content-type\s*:\s*text\/html/i.test(bodyText || '') ||
      /<(?:!DOCTYPE\s+html|html|body|table|div|p|br|a\s+href)\b/i.test(bodyText || '');
    const hasPlainText =
      /text\/plain/i.test(ctVal) ||
      /content-type\s*:\s*text\/plain/i.test(bodyText || '') ||
      (!hasHtml && (bodyText || '').trim().length > 0);
    return { isMultipart, boundary, contentType: ctVal, charset, transferEncoding, hasHtml, hasPlainText };
  }

  function splitEmailHeaderBody(rawInput) {
    const raw = typeof rawInput === 'string' ? rawInput : '';
    if (!raw.trim()) {
      return {
        ok: false,
        code: 'EMPTY',
        error: 'Input is empty. Paste a complete raw email (headers + blank line + body) first.',
      };
    }

    const lines = scanRawLines(raw);
    const crlfCount = lines.filter((l) => l.eol === '\r\n').length;
    const lfCount = lines.filter((l) => l.eol === '\n').length;
    const lineEnding = crlfCount >= lfCount && crlfCount > 0 ? 'CRLF' : 'LF';

    // Skip leading blank lines or optional Unix mbox "From sender date" envelope line
    let idx = 0;
    while (idx < lines.length && /^[ \t]*$/.test(lines[idx].text)) idx++;
    if (idx < lines.length && /^From \S+/.test(lines[idx].text) && !/^From:/.test(lines[idx].text)) {
      idx++;
      while (idx < lines.length && /^[ \t]*$/.test(lines[idx].text)) idx++;
    }
    if (idx >= lines.length) {
      return { ok: false, code: 'EMPTY', error: 'No email content found to split.' };
    }

    const headerStartOffset = lines[idx].start;
    let headerCount = 0;
    let recognizedCount = 0;
    let inHeader = false;
    let splitMethod = null;
    let headerEndOffset = -1;
    let bodyStartOffset = -1;
    let seenMultipartHeader = false;
    let declaredBoundary = '';

    for (let i = idx; i < lines.length; i++) {
      const line = lines[i];
      const txt = line.text;

      // 1) PRIMARY RFC 5322 SEPARATOR: Very first empty line after >= 1 valid header
      if (/^[ \t]*$/.test(txt)) {
        if (headerCount >= 1) {
          splitMethod = 'blank-line';
          headerEndOffset = i > idx ? lines[i - 1].end : line.start;
          bodyStartOffset = line.nextStart;
          break;
        }
        return {
          ok: false,
          code: 'NO_HEADERS',
          error: 'No valid email headers were found before the first blank line.',
        };
      }

      // 2) Folded continuation line (RFC 5322 obs-fold: starts with space or tab)
      if (/^[ \t]+/.test(txt) && inHeader) {
        // Check if a continuation line contains boundary= for multipart fallback detection
        const bCheck = txt.match(/boundary\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i);
        if (bCheck && !declaredBoundary) {
          declaredBoundary = (bCheck[1] || bCheck[2] || bCheck[3] || '').trim();
        }
        continue;
      }

      // 3) Standard RFC 5322 Header-Name: value line
      const m = txt.match(RFC5322_HDR_LINE_RE);
      if (m && isValidHeaderFieldName(m[1])) {
        const lowName = m[1].toLowerCase();
        // Guard against HTML/CSS lines like "color: red;" or "width: 100%;" without preceding real headers
        const looksLikeCssProp =
          headerCount === 0 &&
          /^(?:color|width|height|margin|padding|display|font|background|border|position|top|left|right|bottom|text-align)$/i.test(lowName);
        if (!looksLikeCssProp) {
          headerCount++;
          inHeader = true;
          if (RECOGNIZED_EMAIL_HEADERS.has(lowName) || lowName.startsWith('x-')) {
            recognizedCount++;
          }
          if (lowName === 'content-type') {
            if (/multipart\//i.test(m[2])) seenMultipartHeader = true;
            const bCheck = m[2].match(/boundary\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i);
            if (bCheck) declaredBoundary = (bCheck[1] || bCheck[2] || bCheck[3] || '').trim();
          }
          continue;
        }
      }

      // 4) Non-header line encountered BEFORE any blank line -> Secondary Auto-Detect Fallback
      if (headerCount === 0) {
        return {
          ok: false,
          code: 'NO_HEADERS',
          error: 'Content does not start with valid email headers (expected Header-Name: value lines at the top).',
        };
      }

      const isDeclaredBoundary =
        declaredBoundary && txt.trim().startsWith('--' + declaredBoundary);
      const isGenericMimeBoundary =
        seenMultipartHeader && /^--[A-Za-z0-9'()+_,\-./:=?]{4,}--?[ \t]*$/.test(txt.trim());
      const isHtmlLine = HTML_START_RE.test(txt);
      const isMimePreamble = MIME_PREAMBLE_RE.test(txt);
      const isConfidentProseBody =
        headerCount >= 2 &&
        recognizedCount >= 2 &&
        !/^[A-Za-z0-9-]+:/.test(txt) &&
        txt.trim().length > 0;

      if (isDeclaredBoundary || isGenericMimeBoundary || isHtmlLine || isMimePreamble || isConfidentProseBody) {
        splitMethod = 'auto-detect';
        headerEndOffset = i > idx ? lines[i - 1].end : line.start;
        bodyStartOffset = line.start;
        break;
      }

      return {
        ok: false,
        code: 'AMBIGUOUS',
        error: `Cannot split email confidently near line ${i + 1} ("${txt.slice(0, 48).trim()}"). Add a blank line between headers and body, then try again.`,
      };
    }

    if (!splitMethod || bodyStartOffset < 0) {
      if (headerCount >= 1 && recognizedCount >= 1) {
        return {
          ok: false,
          code: 'NO_BODY',
          error: 'Only email headers were detected — no email body was found after the headers.',
        };
      }
      return {
        ok: false,
        code: 'NO_SEPARATOR',
        error: 'Could not find a blank-line separator or body start between headers and body.',
      };
    }

    if (recognizedCount === 0 && headerCount < 2) {
      return {
        ok: false,
        code: 'NO_HEADERS',
        error: 'No recognizable email headers were detected before the separator.',
      };
    }

    const headers = raw.slice(headerStartOffset, headerEndOffset);
    const body = raw.slice(bodyStartOffset);

    if (!body.trim()) {
      return {
        ok: false,
        code: 'NO_BODY',
        error: 'A separator was found after the headers, but the email body after it is empty.',
      };
    }

    const mimeMeta = extractMimeMeta(headers, body);
    const warnings = [];
    if (splitMethod === 'auto-detect') {
      warnings.push('No blank separator line was present — split boundary was auto-detected.');
    }

    return {
      ok: true,
      headers,
      body,
      method: splitMethod,
      lineEnding,
      headerCount,
      bodyLength: body.length,
      ...mimeMeta,
      warnings,
    };
  }

  // -------------------------------------------------------------------
  // 3. LOSSLESS RFC 5322 HEADER PARSER (Preserves folded/multiline headers)
  // -------------------------------------------------------------------
  function parseHeaderBlocks(headerText) {
    const raw = typeof headerText === 'string' ? headerText : '';
    if (!raw.trim()) return [];
    const lines = scanRawLines(raw);
    const blocks = [];
    let current = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const txt = line.text;
      // Stop if an accidental blank line separates trailing non-header lines? No, preserve order cleanly
      if (/^[ \t]*$/.test(txt)) {
        continue;
      }
      // Folded continuation line
      if (/^[ \t]+/.test(txt) && current && !current.isMalformed) {
        const joinEol = current.lastEol || '\n';
        current.raw += joinEol + txt;
        current.rawValue += joinEol + txt;
        current.lineCount += 1;
        current.isFolded = true;
        current.lastEol = line.eol || current.lineEnding;
        continue;
      }
      const m = txt.match(RFC5322_HDR_LINE_RE);
      if (m && isValidHeaderFieldName(m[1])) {
        const name = m[1];
        const rest = m[2];
        const leadSpaceMatch = rest.match(/^([ \t]*)/);
        const leadWs = leadSpaceMatch ? leadSpaceMatch[1] : '';
        const separator = ':' + (leadWs || '');
        const rawValue = rest.slice(leadWs.length);
        const eol = line.eol || '\n';
        current = {
          id: 'h_' + blocks.length,
          index: blocks.length,
          name,
          lower: name.toLowerCase(),
          separator,
          raw: txt,
          rawValue,
          unfoldedValue: '',
          isFolded: false,
          lineCount: 1,
          lineEnding: eol,
          lastEol: eol,
          isMalformed: false,
        };
        blocks.push(current);
      } else {
        current = {
          id: 'h_' + blocks.length,
          index: blocks.length,
          name: '',
          lower: '',
          separator: '',
          raw: txt,
          rawValue: txt,
          unfoldedValue: txt,
          isFolded: false,
          lineCount: 1,
          lineEnding: line.eol || '\n',
          lastEol: line.eol || '\n',
          isMalformed: true,
        };
        blocks.push(current);
      }
    }

    for (const b of blocks) {
      b.unfoldedValue = b.rawValue.replace(/\r?\n[ \t]+/g, ' ').trim();
      delete b.lastEol;
    }
    return blocks;
  }

  function detectPreferredEol(text) {
    if (!text) return '\n';
    const crlf = (text.match(/\r\n/g) || []).length;
    const totalLf = (text.match(/\n/g) || []).length;
    const lfOnly = totalLf - crlf;
    return crlf > lfOnly ? '\r\n' : '\n';
  }

  function formatBlockRaw(block, newRawValue) {
    if (block.isMalformed) return newRawValue;
    const sep = block.separator || ': ';
    return block.name + sep + newRawValue;
  }

  // -------------------------------------------------------------------
  // 4. INTELLIGENT ISP vs SENDER HEADER CLASSIFICATION ENGINE
  //    - Never blindly removes all X-* headers.
  //    - Provides transparent category, confidence, and human-readable reason.
  // -------------------------------------------------------------------
  const CORE_SENDER_HEADERS = new Map([
    ['from', 'Core sender identity header (RFC 5322)'],
    ['to', 'Primary recipient header (RFC 5322)'],
    ['cc', 'Carbon-copy recipient header (RFC 5322)'],
    ['bcc', 'Blind carbon-copy header (RFC 5322)'],
    ['subject', 'Email subject line (RFC 5322)'],
    ['date', 'Origination date header (RFC 5322)'],
    ['message-id', 'Unique message identifier (RFC 5322)'],
    ['reply-to', 'Sender reply destination header (RFC 5322)'],
    ['sender', 'Authorized sender agent header (RFC 5322)'],
    ['resent-from', 'Resent sender identity header'],
    ['resent-to', 'Resent recipient header'],
    ['resent-date', 'Resent date header'],
    ['resent-message-id', 'Resent message identifier'],
  ]);

  const MIME_TECHNICAL_HEADERS = new Map([
    ['mime-version', 'Required MIME version declaration'],
    ['content-type', 'Defines MIME media type, charset, and multipart boundary'],
    ['content-transfer-encoding', 'Defines body transfer encoding (7bit/8bit/QP/Base64)'],
    ['content-disposition', 'Controls inline/attachment display behavior'],
    ['content-language', 'Declares content language'],
    ['content-id', 'MIME entity identifier'],
    ['content-description', 'Human-readable MIME part description'],
    ['content-location', 'MIME entity location URI'],
  ]);

  const LEGIT_SENDER_META_HEADERS = new Map([
    ['list-unsubscribe', 'Standard one-click / list unsubscribe header (RFC 2369)'],
    ['list-unsubscribe-post', 'RFC 8058 one-click unsubscribe support header'],
    ['list-id', 'Mailing list identifier (RFC 2919)'],
    ['list-help', 'Mailing list help URI (RFC 2369)'],
    ['list-subscribe', 'Mailing list subscribe URI (RFC 2369)'],
    ['list-owner', 'Mailing list administrator URI (RFC 2369)'],
    ['list-archive', 'Mailing list archive URI (RFC 2369)'],
    ['list-post', 'Mailing list post URI (RFC 2369)'],
    ['precedence', 'Bulk/list precedence declaration'],
    ['auto-submitted', 'Automated message indicator (RFC 3834)'],
    ['in-reply-to', 'Email thread parent reference'],
    ['references', 'Email thread reference chain'],
    ['thread-topic', 'Conversation thread topic'],
    ['thread-index', 'Conversation thread index'],
    ['importance', 'Message importance indicator'],
    ['priority', 'Message priority indicator'],
    ['x-priority', 'Standard email client priority header'],
    ['x-msmail-priority', 'Standard mail client priority header'],
    ['x-mailer', 'Sender mail client / generator declaration'],
    ['user-agent', 'Sender user-agent declaration'],
    ['organization', 'Sender organization metadata'],
    ['disposition-notification-to', 'Read receipt request header'],
    ['return-receipt-to', 'Delivery receipt header'],
    ['accept-language', 'Language preference metadata'],
    ['sensitivity', 'Message sensitivity metadata'],
    ['keywords', 'Message keywords metadata'],
    ['comments', 'Sender comment metadata'],
    ['x-entity-ref-id', 'Legitimate client entity correlation ID'],
  ]);

  const ISP_REMOVAL_EXACT = new Map([
    // Routing & Delivery
    ['received', { category: 'Routing & Delivery', reason: 'Server relay hop trace added during mail transit' }],
    ['x-received', { category: 'Routing & Delivery', reason: 'Internal ISP relay hop trace (e.g. Google/Gmail)' }],
    ['return-path', { category: 'Routing & Delivery', reason: 'Receiving MTA envelope bounce path (added on delivery)' }],
    ['delivered-to', { category: 'Routing & Delivery', reason: 'Final mailbox delivery address added by receiving ISP' }],
    ['x-original-to', { category: 'Routing & Delivery', reason: 'Original recipient trace added by receiving MTA' }],
    ['envelope-to', { category: 'Routing & Delivery', reason: 'Envelope recipient added by receiving MTA' }],
    ['x-envelope-from', { category: 'Routing & Delivery', reason: 'Envelope sender added by relay MTA' }],
    ['x-envelope-to', { category: 'Routing & Delivery', reason: 'Envelope recipient added by relay MTA' }],
    ['x-delivered-to', { category: 'Routing & Delivery', reason: 'Delivery trace added by receiving server' }],
    ['x-apparently-to', { category: 'Routing & Delivery', reason: 'Yahoo/ISP recipient routing header' }],
    ['x-forwarded-to', { category: 'Routing & Delivery', reason: 'ISP forwarding trace header' }],
    ['x-forwarded-for', { category: 'Routing & Delivery', reason: 'ISP forwarding address trace header' }],
    ['x-forwarded-encrypted', { category: 'Routing & Delivery', reason: 'ISP encrypted forwarding metadata' }],
    ['x-original-sender', { category: 'Routing & Delivery', reason: 'Original sender recorded by relay/list server' }],
    ['x-original-arrivaltime', { category: 'Routing & Delivery', reason: 'Exchange/IIS arrival timestamp' }],
    ['x-originating-ip', { category: 'Routing & Delivery', reason: 'Originating sender IP recorded by relay/ISP' }],
    ['x-sender-ip', { category: 'Routing & Delivery', reason: 'Sender IP recorded by mail gateway' }],
    ['x-source-ip', { category: 'Routing & Delivery', reason: 'Source IP recorded by receiving server' }],
    ['x-client-ip', { category: 'Routing & Delivery', reason: 'Client IP recorded by relay server' }],
    ['x-remote-ip', { category: 'Routing & Delivery', reason: 'Remote IP recorded by gateway' }],
    ['x-real-ip', { category: 'Routing & Delivery', reason: 'Real IP recorded by proxy/gateway' }],
    ['x-authenticated-sender', { category: 'Routing & Delivery', reason: 'Server-side SMTP auth user trace' }],
    ['x-auth-user', { category: 'Routing & Delivery', reason: 'Server-side SMTP auth trace' }],
    ['original-recipient', { category: 'Routing & Delivery', reason: 'DSN/MTA original recipient trace' }],

    // Authentication & Signing
    ['authentication-results', { category: 'Authentication & Signing', reason: 'Receiving ISP SPF/DKIM/DMARC verification report' }],
    ['x-original-authentication-results', { category: 'Authentication & Signing', reason: 'Prior hop authentication verification result' }],
    ['arc-seal', { category: 'Authentication & Signing', reason: 'Receiving ISP ARC chain cryptographic seal' }],
    ['arc-message-signature', { category: 'Authentication & Signing', reason: 'Receiving ISP ARC chain signature' }],
    ['arc-authentication-results', { category: 'Authentication & Signing', reason: 'Receiving ISP ARC verification result' }],
    ['dkim-signature', { category: 'Authentication & Signing', reason: 'Old sender DKIM signature (invalid once re-sent/modified)' }],
    ['domainkey-signature', { category: 'Authentication & Signing', reason: 'Legacy DomainKeys signature (invalid on re-send)' }],
    ['received-spf', { category: 'Authentication & Signing', reason: 'Receiving server SPF evaluation result' }],
    ['x-auth-result', { category: 'Authentication & Signing', reason: 'ISP authentication evaluation header' }],
    ['x-sid-pra', { category: 'Authentication & Signing', reason: 'Microsoft Sender ID PRA diagnostic header' }],
    ['x-sid-result', { category: 'Authentication & Signing', reason: 'Microsoft Sender ID check result' }],
    ['dkim-filter', { category: 'Authentication & Signing', reason: 'MTA DKIM milter diagnostic header' }],

    // Anti-Spam & Security Scanners
    ['x-microsoft-antispam', { category: 'Anti-Spam & Security', reason: 'Microsoft Exchange Online Protection antispam telemetry' }],
    ['x-microsoft-antispam-prvs', { category: 'Anti-Spam & Security', reason: 'Microsoft antispam internal verification header' }],
    ['x-microsoft-antispam-message-info', { category: 'Anti-Spam & Security', reason: 'Microsoft encrypted antispam scoring blob' }],
    ['x-microsoft-antispam-mailbox-delivery', { category: 'Anti-Spam & Security', reason: 'Microsoft mailbox filtering delivery trace' }],
    ['x-forefront-antispam-report', { category: 'Anti-Spam & Security', reason: 'Microsoft Forefront/EOP spam verdict & SCL report' }],
    ['x-eopattributedmessage', { category: 'Anti-Spam & Security', reason: 'Microsoft EOP message attribution header' }],
    ['x-eoptenantattributedmessage', { category: 'Anti-Spam & Security', reason: 'Microsoft EOP tenant attribution header' }],
    ['x-virus-scanned', { category: 'Anti-Spam & Security', reason: 'Gateway antivirus scan stamp' }],
    ['x-antiabuse', { category: 'Anti-Spam & Security', reason: 'cPanel/Exim anti-abuse trace header' }],
    ['x-complaints-to', { category: 'Anti-Spam & Security', reason: 'ESP/MTA abuse reporting address header' }],

    // ISP / Provider Diagnostics
    ['x-incomingtopheadermarker', { category: 'ISP Diagnostics', reason: 'Microsoft Outlook/Hotmail inbound marker' }],
    ['x-incomingheadercount', { category: 'ISP Diagnostics', reason: 'Microsoft inbound header count telemetry' }],
    ['x-message-info', { category: 'ISP Diagnostics', reason: 'Microsoft Hotmail/Outlook internal delivery info' }],
    ['x-message-delivery', { category: 'ISP Diagnostics', reason: 'Microsoft delivery pipeline trace' }],
    ['x-store-info', { category: 'ISP Diagnostics', reason: 'Microsoft mailbox store diagnostic info' }],
    ['x-ms-publictraffictype', { category: 'ISP Diagnostics', reason: 'Microsoft Exchange traffic type diagnostic' }],
    ['x-ms-traffictypediagnostic', { category: 'ISP Diagnostics', reason: 'Microsoft Exchange routing diagnostic trace' }],
    ['x-ms-has-attach', { category: 'ISP Diagnostics', reason: 'Microsoft Exchange internal attachment flag' }],
    ['x-ms-tnef-correlator', { category: 'ISP Diagnostics', reason: 'Microsoft Exchange TNEF correlator' }],
    ['x-ms-oob-tlc-oobclassifiers', { category: 'ISP Diagnostics', reason: 'Microsoft OOB classifier telemetry' }],

    // ESP / MTA Infrastructure
    ['x-virtual-mta', { category: 'ESP / MTA Infrastructure', reason: 'PowerMTA / relay virtual MTA identifier' }],
    ['x-job', { category: 'ESP / MTA Infrastructure', reason: 'PowerMTA / ESP job identifier' }],
    ['x-envid', { category: 'ESP / MTA Infrastructure', reason: 'PowerMTA / ESP envelope identifier' }],
    ['feedback-id', { category: 'ESP / MTA Infrastructure', reason: 'Original ESP Gmail Feedback Loop identifier' }],
    ['x-feedback-id', { category: 'ESP / MTA Infrastructure', reason: 'Original ESP Feedback Loop identifier' }],
    ['x-php-script', { category: 'ESP / MTA Infrastructure', reason: 'Originating server PHP script fingerprint' }],
    ['x-php-originating-script', { category: 'ESP / MTA Infrastructure', reason: 'Originating server PHP script fingerprint' }],
    ['x-source', { category: 'ESP / MTA Infrastructure', reason: 'Server process source fingerprint' }],
    ['x-source-args', { category: 'ESP / MTA Infrastructure', reason: 'Server process arguments fingerprint' }],
    ['x-source-dir', { category: 'ESP / MTA Infrastructure', reason: 'Server directory fingerprint' }],
    ['x-rpcampaign', { category: 'ESP / MTA Infrastructure', reason: 'Third-party ESP campaign tracking fingerprint' }],

    // Mail Client / Mailbox Export Flags (Mozilla Thunderbird, mbox, POP3/IMAP)
    ['x-mozilla-status', { category: 'Client / Mailbox Export', reason: 'Mozilla Thunderbird local mailbox status flag — always remove' }],
    ['x-mozilla-status2', { category: 'Client / Mailbox Export', reason: 'Mozilla Thunderbird local extended status flag — always remove' }],
    ['x-mozilla-keys', { category: 'Client / Mailbox Export', reason: 'Mozilla Thunderbird local keyword/tag metadata — always remove' }],
    ['x-account-key', { category: 'Client / Mailbox Export', reason: 'Mozilla Thunderbird local account identifier' }],
    ['x-uidl', { category: 'Client / Mailbox Export', reason: 'POP3 / mail client local unique message ID' }],
    ['status', { category: 'Client / Mailbox Export', reason: 'Local mbox mailbox status flag' }],
    ['x-status', { category: 'Client / Mailbox Export', reason: 'Local mbox extended status flag' }],
    ['x-keywords', { category: 'Client / Mailbox Export', reason: 'Local mailbox keyword export flag' }],

    // Additional Exchange / Graph / United Internet (GMX/Web.de) Server Headers
    ['client-request-id', { category: 'ISP Diagnostics', reason: 'Microsoft Exchange / Graph API internal request ID' }],
    ['request-id', { category: 'ISP Diagnostics', reason: 'Microsoft Exchange / server internal request trace ID' }],
    ['x-originatororg', { category: 'ISP Diagnostics', reason: 'Microsoft 365 Exchange Online tenant originator domain' }],
    ['ui-inboundreport', { category: 'Anti-Spam & Security', reason: 'United Internet (GMX/Web.de/1&1) inbound spam & security report' }],
  ]);

  const ISP_REMOVAL_PREFIXES = [
    // Mail Client / Export Prefixes
    { prefix: 'x-mozilla-', category: 'Client / Mailbox Export', reason: 'Mozilla Thunderbird local client metadata — always remove' },

    // Authentication
    { prefix: 'arc-', category: 'Authentication & Signing', reason: 'ARC cryptographic authentication chain header' },
    { prefix: 'bimi-', category: 'Authentication & Signing', reason: 'Receiving ISP BIMI verification header' },
    { prefix: 'x-bimi-', category: 'Authentication & Signing', reason: 'Receiving ISP BIMI diagnostic header' },
    { prefix: 'x-dkim', category: 'Authentication & Signing', reason: 'DKIM diagnostic/verification header' },
    { prefix: 'x-spf', category: 'Authentication & Signing', reason: 'SPF diagnostic/verification header' },
    { prefix: 'x-dmarc', category: 'Authentication & Signing', reason: 'DMARC diagnostic/verification header' },
    { prefix: 'x-google-dkim-', category: 'Authentication & Signing', reason: 'Google internal DKIM signature header' },
    { prefix: 'x-google-spf', category: 'Authentication & Signing', reason: 'Google internal SPF verification header' },

    // Anti-Spam & Security Scanners
    { prefix: 'x-microsoft-antispam', category: 'Anti-Spam & Security', reason: 'Microsoft antispam filtering telemetry' },
    { prefix: 'x-forefront-', category: 'Anti-Spam & Security', reason: 'Microsoft Forefront/EOP security scanner header' },
    { prefix: 'x-exchange-antispam', category: 'Anti-Spam & Security', reason: 'Microsoft Exchange antispam diagnostic' },
    { prefix: 'x-ms-exchange-antispam', category: 'Anti-Spam & Security', reason: 'Microsoft Exchange antispam diagnostic' },
    { prefix: 'x-spam', category: 'Anti-Spam & Security', reason: 'SpamAssassin / gateway spam scoring header' },
    { prefix: 'x-proofpoint-', category: 'Anti-Spam & Security', reason: 'Proofpoint security gateway header' },
    { prefix: 'x-barracuda-', category: 'Anti-Spam & Security', reason: 'Barracuda spam firewall header' },
    { prefix: 'x-ironport-', category: 'Anti-Spam & Security', reason: 'Cisco IronPort gateway header' },
    { prefix: 'x-mimecast-', category: 'Anti-Spam & Security', reason: 'Mimecast security gateway header' },
    { prefix: 'x-vadesecure-', category: 'Anti-Spam & Security', reason: 'VadeSecure mail filter header' },
    { prefix: 'x-vr-', category: 'Anti-Spam & Security', reason: 'VadeRetro / VadeSecure filtering score header' },
    { prefix: 'x-ovir-', category: 'Anti-Spam & Security', reason: 'OVH / Vade mail filtering header' },
    { prefix: 'x-rspamd-', category: 'Anti-Spam & Security', reason: 'Rspamd antispam diagnostic header' },
    { prefix: 'x-antivirus', category: 'Anti-Spam & Security', reason: 'Antivirus scanner stamp header' },
    { prefix: 'x-virus-', category: 'Anti-Spam & Security', reason: 'Antivirus scanner header' },
    { prefix: 'x-amavis-', category: 'Anti-Spam & Security', reason: 'Amavis content filter header' },
    { prefix: 'x-cmae-', category: 'Anti-Spam & Security', reason: 'Cloudmark antispam engine header' },
    { prefix: 'x-cloudmark-', category: 'Anti-Spam & Security', reason: 'Cloudmark antispam header' },
    { prefix: 'x-sophos-', category: 'Anti-Spam & Security', reason: 'Sophos security gateway header' },
    { prefix: 'x-trendmicro-', category: 'Anti-Spam & Security', reason: 'Trend Micro gateway scanner header' },
    { prefix: 'x-symantec-', category: 'Anti-Spam & Security', reason: 'Symantec/Brightmail scanner header' },
    { prefix: 'x-brightmail-', category: 'Anti-Spam & Security', reason: 'Brightmail antispam header' },
    { prefix: 'x-messagelabs-', category: 'Anti-Spam & Security', reason: 'MessageLabs security scanner header' },
    { prefix: 'x-mailscanner', category: 'Anti-Spam & Security', reason: 'MailScanner filtering header' },
    { prefix: 'x-dspam-', category: 'Anti-Spam & Security', reason: 'DSPAM antispam filter header' },
    { prefix: 'x-report-abuse', category: 'Anti-Spam & Security', reason: 'ESP/MTA abuse reporting trace' },
    { prefix: 'x-abuse-', category: 'Anti-Spam & Security', reason: 'ISP/MTA abuse metadata header' },

    // ISP / Mailbox Provider Diagnostics
    { prefix: 'x-ms-exchange-', category: 'ISP Diagnostics', reason: 'Microsoft Exchange internal server header' },
    { prefix: 'x-ms-office365-', category: 'ISP Diagnostics', reason: 'Microsoft 365 internal diagnostic header' },
    { prefix: 'x-ms-traffictype', category: 'ISP Diagnostics', reason: 'Microsoft traffic routing diagnostic' },
    { prefix: 'x-google-', category: 'ISP Diagnostics', reason: 'Google/Gmail internal routing & diagnostic header' },
    { prefix: 'x-gm-', category: 'ISP Diagnostics', reason: 'Gmail internal message-state header' },
    { prefix: 'x-gfe-', category: 'ISP Diagnostics', reason: 'Google Front End proxy header' },
    { prefix: 'x-yahoo-', category: 'ISP Diagnostics', reason: 'Yahoo Mail internal diagnostic header' },
    { prefix: 'x-ymail-', category: 'ISP Diagnostics', reason: 'Yahoo Mail internal routing header' },
    { prefix: 'x-rocket-', category: 'ISP Diagnostics', reason: 'Yahoo RocketMail internal header' },
    { prefix: 'x-zoho-', category: 'ISP Diagnostics', reason: 'Zoho Mail internal diagnostic header' },
    { prefix: 'x-aol-', category: 'ISP Diagnostics', reason: 'AOL Mail internal diagnostic header' },
    { prefix: 'x-icloud-', category: 'ISP Diagnostics', reason: 'Apple iCloud internal diagnostic header' },
    { prefix: 'x-apple-', category: 'ISP Diagnostics', reason: 'Apple Mail server internal header' },
    { prefix: 'x-proton-', category: 'ISP Diagnostics', reason: 'ProtonMail internal diagnostic header' },
    { prefix: 'x-ovh-', category: 'ISP Diagnostics', reason: 'OVH Mail server diagnostic header' },
    { prefix: 'x-orange-', category: 'ISP Diagnostics', reason: 'Orange ISP mail diagnostic header' },
    { prefix: 'x-sfr-', category: 'ISP Diagnostics', reason: 'SFR ISP mail diagnostic header' },
    { prefix: 'x-free-', category: 'ISP Diagnostics', reason: 'Free.fr ISP mail diagnostic header' },
    { prefix: 'x-gmx-', category: 'ISP Diagnostics', reason: 'GMX ISP mail diagnostic header' },
    { prefix: 'x-ui-', category: 'ISP Diagnostics', reason: 'United Internet (GMX/Web.de/1&1) diagnostic header' },
    { prefix: 'ui-', category: 'Anti-Spam & Security', reason: 'United Internet (GMX/Web.de/1&1) inbound gateway header' },
    { prefix: 'x-ionos-', category: 'ISP Diagnostics', reason: 'IONOS server diagnostic header' },
    { prefix: 'x-yandex-', category: 'ISP Diagnostics', reason: 'Yandex Mail diagnostic header' },
    { prefix: 'x-mailru-', category: 'ISP Diagnostics', reason: 'Mail.ru diagnostic header' },

    // ESP / MTA Infrastructure Fingerprints
    { prefix: 'x-pmta-', category: 'ESP / MTA Infrastructure', reason: 'PowerMTA infrastructure header' },
    { prefix: 'x-ses-', category: 'ESP / MTA Infrastructure', reason: 'Amazon SES infrastructure trace' },
    { prefix: 'x-aws-', category: 'ESP / MTA Infrastructure', reason: 'AWS infrastructure trace' },
    { prefix: 'x-amz-', category: 'ESP / MTA Infrastructure', reason: 'Amazon infrastructure trace' },
    { prefix: 'x-sg-', category: 'ESP / MTA Infrastructure', reason: 'SendGrid infrastructure tracking header' },
    { prefix: 'x-sendgrid-', category: 'ESP / MTA Infrastructure', reason: 'SendGrid infrastructure header' },
    { prefix: 'x-mailgun-', category: 'ESP / MTA Infrastructure', reason: 'Mailgun infrastructure header' },
    { prefix: 'x-postmark-', category: 'ESP / MTA Infrastructure', reason: 'Postmark infrastructure header' },
    { prefix: 'x-mandrill-', category: 'ESP / MTA Infrastructure', reason: 'Mandrill infrastructure header' },
    { prefix: 'x-mc-', category: 'ESP / MTA Infrastructure', reason: 'Mailchimp infrastructure header' },
    { prefix: 'x-mailchimp-', category: 'ESP / MTA Infrastructure', reason: 'Mailchimp infrastructure header' },
    { prefix: 'x-sparkpost-', category: 'ESP / MTA Infrastructure', reason: 'SparkPost infrastructure header' },
    { prefix: 'x-msys-', category: 'ESP / MTA Infrastructure', reason: 'SparkPost/MessageSystems header' },
    { prefix: 'x-klaviyo-', category: 'ESP / MTA Infrastructure', reason: 'Klaviyo ESP infrastructure header' },
    { prefix: 'x-hubspot-', category: 'ESP / MTA Infrastructure', reason: 'HubSpot ESP infrastructure header' },
    { prefix: 'x-sfdc-', category: 'ESP / MTA Infrastructure', reason: 'Salesforce infrastructure header' },
    { prefix: 'x-salesforce-', category: 'ESP / MTA Infrastructure', reason: 'Salesforce infrastructure header' },
    { prefix: 'x-marketo-', category: 'ESP / MTA Infrastructure', reason: 'Marketo ESP infrastructure header' },
    { prefix: 'x-sib-', category: 'ESP / MTA Infrastructure', reason: 'Brevo/Sendinblue infrastructure header' },
    { prefix: 'x-sendinblue-', category: 'ESP / MTA Infrastructure', reason: 'Sendinblue infrastructure header' },
    { prefix: 'x-brevo-', category: 'ESP / MTA Infrastructure', reason: 'Brevo infrastructure header' },
    { prefix: 'x-mailjet-', category: 'ESP / MTA Infrastructure', reason: 'Mailjet infrastructure header' },
    { prefix: 'x-mj-', category: 'ESP / MTA Infrastructure', reason: 'Mailjet infrastructure header' },
    { prefix: 'x-csa-', category: 'ESP / MTA Infrastructure', reason: 'Certified Senders Alliance diagnostic header' },
    { prefix: 'x-cpanel-', category: 'ESP / MTA Infrastructure', reason: 'cPanel MTA diagnostic header' },
    { prefix: 'x-exim-', category: 'ESP / MTA Infrastructure', reason: 'Exim MTA diagnostic header' },
    { prefix: 'x-postfix-', category: 'ESP / MTA Infrastructure', reason: 'Postfix MTA diagnostic header' },
    { prefix: 'x-mdaemon-', category: 'ESP / MTA Infrastructure', reason: 'MDaemon server diagnostic header' },
  ];

  // Conservative heuristic tokens ONLY for unambiguous unknown ISP/security headers
  const INFRA_HEURISTIC_RE = /(?:antispam|anti-spam|spam-score|spam-status|spam-flag|spam-report|forefront|antivirus|virus-scan|malware|quarantine|traffictype|incomingheader|originating-ip|auth-result|authentication-result|dkim-result|spf-result|dmarc-result|bounce-key|mta-id|relay-id)/i;

  function classifyHeader(block) {
    if (!block || block.isMalformed) {
      return {
        action: 'remove',
        category: 'Malformed Line',
        reason: 'Non-standard line without valid RFC 5322 Header-Name: value syntax',
        confidence: 'medium',
        protectedTechnical: false,
        ruleId: 'malformed',
      };
    }
    const low = block.lower;

    // Tier 1: Protected Core, MIME, and Legitimate Sender Metadata
    if (CORE_SENDER_HEADERS.has(low)) {
      return {
        action: 'keep',
        category: 'Core Sender',
        reason: CORE_SENDER_HEADERS.get(low),
        confidence: 'high',
        protectedTechnical: false,
        ruleId: 'core:' + low,
      };
    }
    if (MIME_TECHNICAL_HEADERS.has(low)) {
      return {
        action: 'keep',
        category: 'MIME & Structure',
        reason: MIME_TECHNICAL_HEADERS.get(low),
        confidence: 'high',
        protectedTechnical: true,
        ruleId: 'mime:' + low,
      };
    }
    if (LEGIT_SENDER_META_HEADERS.has(low)) {
      return {
        action: 'keep',
        category: 'List & Threading',
        reason: LEGIT_SENDER_META_HEADERS.get(low),
        confidence: 'high',
        protectedTechnical: false,
        ruleId: 'meta:' + low,
      };
    }

    // Tier 2: Exact ISP / Server / Infrastructure Rules
    if (ISP_REMOVAL_EXACT.has(low)) {
      const hit = ISP_REMOVAL_EXACT.get(low);
      return {
        action: 'remove',
        category: hit.category,
        reason: hit.reason,
        confidence: 'high',
        protectedTechnical: false,
        ruleId: 'isp-exact:' + low,
      };
    }

    // Tier 2b: Known ISP / Security / ESP Prefix Rules
    for (const rule of ISP_REMOVAL_PREFIXES) {
      if (low.startsWith(rule.prefix)) {
        return {
          action: 'remove',
          category: rule.category,
          reason: rule.reason,
          confidence: 'high',
          protectedTechnical: false,
          ruleId: 'isp-prefix:' + rule.prefix,
        };
      }
    }

    // Tier 3: Conservative heuristic for unknown ISP/security diagnostic names
    if (INFRA_HEURISTIC_RE.test(low)) {
      return {
        action: 'remove',
        category: 'Anti-Spam & Security',
        reason: 'Matches ISP security/diagnostic header naming pattern',
        confidence: 'medium',
        protectedTechnical: false,
        ruleId: 'heuristic:' + low,
      };
    }

    // Tier 4: Preserve unknown / custom sender headers (NEVER blindly strip X-*!)
    return {
      action: 'keep',
      category: 'Custom Sender',
      reason: low.startsWith('x-')
        ? 'Custom sender X-header — preserved (not an ISP/server diagnostic header)'
        : 'Custom sender-defined header — preserved',
      confidence: 'high',
      protectedTechnical: false,
      ruleId: 'custom-keep',
    };
  }

  function classifyHeaders(blocks) {
    const map = {};
    for (const b of blocks) {
      map[b.id] = classifyHeader(b);
    }
    return map;
  }

  // -------------------------------------------------------------------
  // 5. DYNAMIC REPLACEMENT CANDIDATE DETECTION ENGINE
  //    - Uses exact character offsets in block.rawValue so folded headers,
  //      quotes, <angle brackets>, and MIME parameters stay intact!
  //    - Strictly reuses REAL Main App tags only.
  //    - Never auto-replaces fixed technical MIME values (MIME-Version,
  //      Content-Type media type & multipart boundary, Transfer-Encoding).
  // -------------------------------------------------------------------
  const EMAIL_ADDR_RE = /([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,})/g;
  const RFC2822_DATE_RE = /(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s*)?\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}\s+\d{2}:\d{2}(?::\d{2})?(?:\s*(?:[+-]\d{4}|UTC|GMT|EST|EDT|CST|CDT|MST|MDT|PST|PDT)(?:\s*\([A-Z]{2,5}\))?)?/i;
  const IPV4_RE = /\b((?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))\b/g;
  const FREEMAIL_DOMAINS = new Set([
    'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'hotmail.com',
    'outlook.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com',
    'protonmail.com', 'proton.me', 'gmx.com', 'gmx.de', 'mail.com', 'zoho.com',
  ]);

  function detectSenderDomain(blocks) {
    const priority = ['from', 'sender', 'reply-to', 'message-id', 'return-path'];
    let fallbackDom = '';
    for (const hdrName of priority) {
      for (const b of blocks) {
        if (b.lower !== hdrName) continue;
        const m = b.unfoldedValue.match(/[A-Za-z0-9._%+\-]+@([A-Za-z0-9.\-]+\.[A-Za-z]{2,})/);
        if (m) {
          const dom = m[1].toLowerCase().replace(/\.$/, '');
          if (!fallbackDom) fallbackDom = dom;
          if (!FREEMAIL_DOMAINS.has(dom)) return dom;
        }
      }
    }
    return fallbackDom;
  }

  function findDisplayNameAndEmailSpans(rawValue) {
    // Handles:
    //   John Smith <john@example.com>
    //   "John Smith" <john@example.com>
    //   "John Smith"\r\n\t<john@example.com>
    //   <john@example.com>
    //   john@example.com
    const res = { nameSpan: null, emailSpan: null };
    const angleMatch = rawValue.match(/<\s*([^<>\s@]+@[^<>\s@]+\.[^<>\s@>]+)\s*>/);
    if (angleMatch) {
      const fullAngleIdx = angleMatch.index;
      const addr = angleMatch[1];
      const addrStart = rawValue.indexOf(addr, fullAngleIdx);
      res.emailSpan = { start: addrStart, end: addrStart + addr.length, text: addr };

      // Extract display name before '<'
      const before = rawValue.slice(0, fullAngleIdx);
      const trimmedBefore = before.trim();
      if (trimmedBefore.length > 0) {
        // If wrapped in double quotes "..." -> target inner text so quotes stay clean!
        const qMatch = before.match(/^(\s*)"([\s\S]+?)"(\s*)$/);
        if (qMatch) {
          const innerStart = qMatch[1].length + 1;
          const innerText = qMatch[2];
          if (innerText.trim().length > 0) {
            res.nameSpan = { start: innerStart, end: innerStart + innerText.length, text: innerText };
          }
        } else {
          const leadLen = before.length - before.trimStart().length;
          const trailLen = before.length - before.trimEnd().length;
          const endIdx = before.length - trailLen;
          if (endIdx > leadLen) {
            res.nameSpan = { start: leadLen, end: endIdx, text: rawValue.slice(leadLen, endIdx) };
          }
        }
      }
      return res;
    }

    // Bare email without angle brackets
    const bareMatch = rawValue.match(/([A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,})/);
    if (bareMatch) {
      res.emailSpan = {
        start: bareMatch.index,
        end: bareMatch.index + bareMatch[1].length,
        text: bareMatch[1],
      };
    }
    return res;
  }

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function classifySegmentToRandomTag(seg) {
    const s = String(seg || '');
    const len = s.length;
    if (len === 0) return '';
    if (/^\d+$/.test(s)) return `[n_${len}]`;
    if (/^[A-Z]+$/.test(s)) return `[au_${len}]`;
    if (/^[a-z]+$/.test(s)) return `[al_${len}]`;
    if (/^[A-Za-z]+$/.test(s)) return `[a_${len}]`;
    // Pure hex (both digits and A-F/a-f, no G-Z/g-z, length >= 6)
    if (len >= 6 && /^[0-9A-F]+$/.test(s) && /[A-F]/.test(s) && /\d/.test(s)) return `[hu_${len}]`;
    if (len >= 6 && /^[0-9a-f]+$/.test(s) && /[a-f]/.test(s) && /\d/.test(s)) return `[hl_${len}]`;
    if (/^[A-Z0-9]+$/.test(s)) return `[anu_${len}]`;
    if (/^[a-z0-9]+$/.test(s)) return `[anl_${len}]`;
    return `[an_${len}]`;
  }

  function mirrorAlnumString(str) {
    return String(str || '').replace(/[A-Za-z0-9]+/g, (seg) => classifySegmentToRandomTag(seg));
  }

  function upgradeDuplicateRandomTags(pattern) {
    // production_test.py caches non-unique tags per message; if the exact same
    // random tag appears >1 time inside one Message-ID, switch those repeats to unique [u...].
    const counts = {};
    const re = /\[(anl|anu|al|au|an|hl|hu|a|n)_(\d+)\]/gi;
    let m;
    while ((m = re.exec(pattern)) !== null) {
      const key = m[0].toLowerCase();
      counts[key] = (counts[key] || 0) + 1;
    }
    return pattern.replace(re, (full, kind, len) => {
      if ((counts[full.toLowerCase()] || 0) > 1) {
        return `[u${kind}_${len}]`;
      }
      return full;
    });
  }

  function buildMirrorMessageIdPattern(rawMid, senderDomain) {
    const bare = String(rawMid || '').trim().replace(/^<|>$/g, '');
    const atIdx = bare.indexOf('@');
    if (atIdx <= 0 || atIdx >= bare.length - 1) {
      return {
        mirrored: '<[a_7].[n_5].[n_3].[a_3]-[email_b64]@[domain]>',
        localPattern: '[a_7].[n_5].[n_3].[a_3]-[email_b64]',
        hostPattern: '[domain]',
      };
    }

    const local = bare.slice(0, atIdx);
    const host = bare.slice(atIdx + 1);
    let localPatternRaw;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(local)) {
      localPatternRaw = '[hl_8]-[uhl_4]-[uhl_4]-[uhl_4]-[hl_12]';
    } else if (/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/.test(local)) {
      localPatternRaw = '[hu_8]-[uhu_4]-[uhu_4]-[uhu_4]-[hu_12]';
    } else {
      localPatternRaw = mirrorAlnumString(local);
    }

    const lowHost = host.toLowerCase().replace(/\.$/, '');
    const lowSender = String(senderDomain || '').toLowerCase().replace(/\.$/, '');
    const labels = host.split('.');
    let hostPatternRaw = host;
    const first = labels[0] || '';
    const hasDynamicNode = labels.length >= 3 && /[A-Za-z]/.test(first) && /\d/.test(first) && first.length >= 4;

    if (hasDynamicNode) {
      const rest = labels.slice(1).join('.');
      const lowRest = rest.toLowerCase().replace(/\.$/, '');
      const firstOut = /^[A-Za-z0-9]+$/.test(first)
        ? classifySegmentToRandomTag(first)
        : first.replace(/[A-Za-z0-9]+/g, (seg) => (/\d/.test(seg) ? classifySegmentToRandomTag(seg) : seg));
      const restOut = lowSender && lowRest === lowSender ? '[domain]' : rest;
      hostPatternRaw = `${firstOut}.${restOut}`;
    } else if (lowSender && lowHost === lowSender) {
      hostPatternRaw = '[domain]';
    } else if (lowSender && lowHost.endsWith('.' + lowSender)) {
      const prefix = host.slice(0, host.length - lowSender.length - 1);
      hostPatternRaw = `${prefix}.[domain]`;
    }

    const combined = upgradeDuplicateRandomTags(`${localPatternRaw}@${hostPatternRaw}`);
    const outAt = combined.indexOf('@');
    return {
      mirrored: `<${combined}>`,
      localPattern: combined.slice(0, outAt),
      hostPattern: combined.slice(outAt + 1),
    };
  }

  function detectReplaceableValues(blocks, options) {
    const opts = options || {};
    const senderDomain = opts.senderDomain || detectSenderDomain(blocks);
    const candidates = [];
    let seq = 0;

    const pushCand = (cand) => {
      // Never suggest replacing a span that already contains a real app tag!
      if (!cand.originalText || containsAppTag(cand.originalText)) return;
      if (cand.startInRawValue < 0 || cand.endInRawValue <= cand.startInRawValue) return;
      candidates.push({
        id: `c_${cand.blockId}_${cand.partType}_${seq++}`,
        ...cand,
      });
    };

    for (const block of blocks) {
      if (block.isMalformed) continue;
      const low = block.lower;
      const rv = block.rawValue;
      if (!rv || !rv.trim()) continue;

      if (low === 'from') {
        const { nameSpan, emailSpan } = findDisplayNameAndEmailSpans(rv);
        if (nameSpan) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'From Display Name',
            partType: 'from_name',
            originalText: nameSpan.text,
            startInRawValue: nameSpan.start,
            endInRawValue: nameSpan.end,
            suggestedTag: '[from_name]',
            alternatives: [
              { tag: '[from_name]', label: '[from_name] — From Name field' },
              { tag: '[a_5]', label: '[a_5] — Random 5-char alpha' },
              { tag: '[al_8]', label: '[al_8] — Random 8-char lowercase' },
              { tag: '[placeholder1]', label: '[placeholder1] — Custom placeholder #1' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Sender display name maps to [from_name]',
          });
        }
        if (emailSpan) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'From Email Address',
            partType: 'from_email',
            originalText: emailSpan.text,
            startInRawValue: emailSpan.start,
            endInRawValue: emailSpan.end,
            suggestedTag: '[a_7]@[domain]',
            alternatives: [
              { tag: '[a_7]@[domain]', label: '[a_7]@[domain] — Random sender on sending domain' },
              { tag: '[smtp_user]', label: '[smtp_user] — SMTP / OATH2 sender mailbox' },
              { tag: '[a_7]@[custom_domain]', label: '[a_7]@[custom_domain] — Custom VMTA domain' },
              { tag: '[a_7]@[static_domain]', label: '[a_7]@[static_domain] — Static domain' },
              { tag: '[return_path]', label: '[return_path] — Return Path value' },
              { tag: 'noreply@[domain]', label: 'noreply@[domain] — Static local-part + [domain]' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Hardcoded sender address maps to dynamic sending domain tag',
          });
        }
        continue;
      }

      if (low === 'to') {
        const { nameSpan, emailSpan } = findDisplayNameAndEmailSpans(rv);
        if (nameSpan) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Recipient Display Name',
            partType: 'to_name',
            originalText: nameSpan.text,
            startInRawValue: nameSpan.start,
            endInRawValue: nameSpan.end,
            suggestedTag: '[full_name]',
            alternatives: [
              { tag: '[full_name]', label: '[full_name] — Recipient full name' },
              { tag: '[first_name]', label: '[first_name] — Recipient first name' },
              { tag: '[email_user]', label: '[email_user] — Recipient local part' },
            ],
            autoEligible: true,
            confidence: 'medium',
            reason: 'Recipient display name maps to [full_name]',
          });
        }
        if (emailSpan) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Recipient Email',
            partType: 'to_email',
            originalText: emailSpan.text,
            startInRawValue: emailSpan.start,
            endInRawValue: emailSpan.end,
            suggestedTag: '[email]',
            alternatives: [
              { tag: '[email]', label: '[email] — Recipient email address' },
              { tag: '[to]', label: '[to] — Recipient email (alias)' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Recipient email address maps to [email]',
          });
        }
        continue;
      }

      if (low === 'cc') {
        const { emailSpan } = findDisplayNameAndEmailSpans(rv);
        if (emailSpan) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'CC Email',
            partType: 'cc_email',
            originalText: emailSpan.text,
            startInRawValue: emailSpan.start,
            endInRawValue: emailSpan.end,
            suggestedTag: '[email]',
            alternatives: [
              { tag: '[email]', label: '[email] — Recipient email address' },
              { tag: '[auto_reply_mailbox]', label: '[auto_reply_mailbox] — Auto reply mailbox' },
            ],
            autoEligible: false,
            confidence: 'medium',
            reason: 'Optional CC email mapping (unchecked in Replace All by default)',
          });
        }
        continue;
      }

      if (low === 'subject') {
        const lead = rv.length - rv.trimStart().length;
        const trail = rv.length - rv.trimEnd().length;
        const endIdx = rv.length - trail;
        const val = rv.slice(lead, endIdx);
        if (val) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Subject Line',
            partType: 'subject',
            originalText: val,
            startInRawValue: lead,
            endInRawValue: endIdx,
            suggestedTag: '[subject]',
            alternatives: [
              { tag: '[subject]', label: '[subject] — Subject field' },
              { tag: '[subject] [an_5]', label: '[subject] [an_5] — Subject + random token' },
              { tag: '[greeting] [first_name]', label: '[greeting] [first_name] — Dynamic greeting' },
              { tag: '[placeholder1]', label: '[placeholder1] — Custom placeholder #1' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Hardcoded subject maps to [subject]',
          });
        }
        continue;
      }

      if (low === 'date') {
        const dm = rv.match(RFC2822_DATE_RE);
        if (dm) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Header Date (RFC 2822)',
            partType: 'date',
            originalText: dm[0],
            startInRawValue: dm.index,
            endInRawValue: dm.index + dm[0].length,
            suggestedTag: '[mail_date]',
            alternatives: [
              { tag: '[mail_date]', label: '[mail_date] — Current RFC 2822 date' },
              { tag: '[mail_date_-1m]', label: '[mail_date_-1m] — 1 minute earlier' },
              { tag: '[mail_date_-2m]', label: '[mail_date_-2m] — 2 minutes earlier' },
              { tag: '[mail_date_-1m_-4m]', label: '[mail_date_-1m_-4m] — Random jitter (-1m..-4m)' },
              { tag: '[mail_date_utc]', label: '[mail_date_utc] — Current date in UTC' },
              { tag: '[mail_date_-2m_-0500]', label: '[mail_date_-2m_-0500] — -2m in -0500 TZ' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Static RFC 2822 date maps to [mail_date]',
          });
        }
        continue;
      }

      if (low === 'reply-to') {
        const { nameSpan, emailSpan } = findDisplayNameAndEmailSpans(rv);
        if (nameSpan) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Reply-To Display Name',
            partType: 'reply_to_name',
            originalText: nameSpan.text,
            startInRawValue: nameSpan.start,
            endInRawValue: nameSpan.end,
            suggestedTag: '[from_name]',
            alternatives: [
              { tag: '[from_name]', label: '[from_name] — From Name field' },
              { tag: '[placeholder1]', label: '[placeholder1] — Custom placeholder #1' },
            ],
            autoEligible: true,
            confidence: 'medium',
            reason: 'Reply-To display name maps to [from_name]',
          });
        }
        if (emailSpan) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Reply-To Email',
            partType: 'reply_to_email',
            originalText: emailSpan.text,
            startInRawValue: emailSpan.start,
            endInRawValue: emailSpan.end,
            suggestedTag: 'reply_to@[domain]',
            alternatives: [
              { tag: 'reply_to@[domain]', label: 'reply_to@[domain] — App default Reply-To' },
              { tag: '[a_6]@[domain]', label: '[a_6]@[domain] — Random address on [domain]' },
              { tag: '[auto_reply_mailbox]', label: '[auto_reply_mailbox] — Auto Reply Mailbox' },
              { tag: '[smtp_user]', label: '[smtp_user] — SMTP / OATH2 mailbox' },
              { tag: 'reply_to@[custom_domain]', label: 'reply_to@[custom_domain] — Custom VMTA domain' },
              { tag: 'reply_to@[static_domain]', label: 'reply_to@[static_domain] — Static domain' },
              { tag: '[return_path]', label: '[return_path] — Return Path value' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Hardcoded Reply-To address maps to sending domain tag',
          });
        }
        continue;
      }

      if (low === 'sender') {
        const { emailSpan } = findDisplayNameAndEmailSpans(rv);
        if (emailSpan) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Sender Email',
            partType: 'sender_email',
            originalText: emailSpan.text,
            startInRawValue: emailSpan.start,
            endInRawValue: emailSpan.end,
            suggestedTag: '[a_6]@[domain]',
            alternatives: [
              { tag: '[a_6]@[domain]', label: '[a_6]@[domain] — Random sender on [domain]' },
              { tag: '[smtp_user]', label: '[smtp_user] — SMTP / OATH2 mailbox' },
              { tag: '[return_path]', label: '[return_path] — Return Path' },
              { tag: '[a_6]@[custom_domain]', label: '[a_6]@[custom_domain] — Custom VMTA domain' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Hardcoded Sender address maps to dynamic sending domain',
          });
        }
        continue;
      }

      if (low === 'message-id') {
        // Match full <local@domain> so replacing with [message_id] (which expands WITH <>) never yields <<...>>
        const midMatch = rv.match(/<[^<>\s@]+@[^<>\s@]+>/);
        if (midMatch) {
          const mirror = buildMirrorMessageIdPattern(midMatch[0], senderDomain);
          const alts = [
            { tag: mirror.mirrored, label: `${mirror.mirrored} — Matches original format` },
          ];
          const localOnDomain = `<${mirror.localPattern}@[domain]>`;
          if (localOnDomain !== mirror.mirrored) {
            alts.push({ tag: localOnDomain, label: `${localOnDomain} — Original local format + [domain]` });
          }
          alts.push(
            { tag: '<[a_7].[n_5].[n_3].[a_3]-[email_b64]@[domain]>', label: '<[a_7].[n_5].[n_3].[a_3]-[email_b64]@[domain]> — App default' },
            { tag: '[message_id]', label: '[message_id] — Auto-generated <uuid@domain>' },
            { tag: '<[uuid]@[domain]>', label: '<[uuid]@[domain]> — UUID on sending domain' },
            { tag: '<[hl_16].[n_10]@[domain]>', label: '<[hl_16].[n_10]@[domain]> — Random hex+digits' },
            { tag: '<[uan_16]@[custom_domain]>', label: '<[uan_16]@[custom_domain]> — Custom domain ID' }
          );
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Message-ID Token',
            partType: 'message_id',
            originalText: midMatch[0],
            startInRawValue: midMatch.index,
            endInRawValue: midMatch.index + midMatch[0].length,
            suggestedTag: mirror.mirrored,
            alternatives: alts,
            autoEligible: true,
            confidence: 'high',
            reason: 'Mirrors original Message-ID structure & character lengths with dynamic app tags',
          });
        }
        continue;
      }

      if (low === 'return-path') {
        const { emailSpan } = findDisplayNameAndEmailSpans(rv);
        if (emailSpan) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Return-Path Address',
            partType: 'return_path',
            originalText: emailSpan.text,
            startInRawValue: emailSpan.start,
            endInRawValue: emailSpan.end,
            suggestedTag: '[return_path]',
            alternatives: [
              { tag: '[return_path]', label: '[return_path] — Return Path field' },
              { tag: '[a_6]@[domain]', label: '[a_6]@[domain] — Random bounce address' },
              { tag: '[smtp_user]', label: '[smtp_user] — SMTP / OATH2 mailbox' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Return-Path address maps to [return_path]',
          });
        }
        continue;
      }

      if (low === 'list-unsubscribe') {
        const urlRe = /https?:\/\/[^\s>,;]+/gi;
        let um;
        while ((um = urlRe.exec(rv)) !== null) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Unsubscribe URL',
            partType: 'unsub_url',
            originalText: um[0],
            startInRawValue: um.index,
            endInRawValue: um.index + um[0].length,
            suggestedTag: 'http://[domain]/[unsub]',
            alternatives: [
              { tag: 'http://[domain]/[unsub]', label: 'http://[domain]/[unsub] — Standard unsub link' },
              { tag: '[short_unsub]', label: '[short_unsub] — Short unsubscribe link' },
              { tag: 'http://[domain]/[optout]', label: 'http://[domain]/[optout] — Opt-out link' },
              { tag: '[short_optout]', label: '[short_optout] — Short opt-out link' },
              { tag: 'https://[redirect]/[unsub]', label: 'https://[redirect]/[unsub] — Redirect unsub link' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Hardcoded unsubscribe URL maps to app [unsub] tag',
          });
        }
        const mailtoRe = /mailto:[^\s>,;]+/gi;
        let mm;
        while ((mm = mailtoRe.exec(rv)) !== null) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Unsubscribe Mailto',
            partType: 'unsub_mailto',
            originalText: mm[0],
            startInRawValue: mm.index,
            endInRawValue: mm.index + mm[0].length,
            suggestedTag: 'mailto:unsub@[domain]',
            alternatives: [
              { tag: 'mailto:unsub@[domain]', label: 'mailto:unsub@[domain] — Unsub mailbox on [domain]' },
              { tag: 'mailto:[a_5]@[domain]', label: 'mailto:[a_5]@[domain] — Random mailbox on [domain]' },
              { tag: 'mailto:[auto_reply_mailbox]', label: 'mailto:[auto_reply_mailbox] — Auto reply mailbox' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Hardcoded unsubscribe mailto maps to sending [domain]',
          });
        }
        continue;
      }

      if (low === 'received') {
        // Only runs on Received if user explicitly restored a Received hop!
        const dm = rv.match(RFC2822_DATE_RE);
        if (dm) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Received Hop Date',
            partType: 'received_date',
            originalText: dm[0],
            startInRawValue: dm.index,
            endInRawValue: dm.index + dm[0].length,
            suggestedTag: '[mail_date_-1m]',
            alternatives: [
              { tag: '[mail_date_-1m]', label: '[mail_date_-1m] — 1 min before send' },
              { tag: '[mail_date_-30s]', label: '[mail_date_-30s] — 30 sec before send' },
              { tag: '[mail_date_-2m]', label: '[mail_date_-2m] — 2 min before send' },
              { tag: '[mail_date_-1m_-4m]', label: '[mail_date_-1m_-4m] — Jittered (-1m..-4m)' },
              { tag: '[mail_date]', label: '[mail_date] — Current date' },
            ],
            autoEligible: true,
            confidence: 'high',
            reason: 'Received hop timestamp maps to offset [mail_date_-1m]',
          });
        }
        const forMatch = rv.match(/\bfor\s+<([^<>\s@]+@[^<>\s@]+)>/i);
        if (forMatch) {
          const addr = forMatch[1];
          const addrPos = rv.indexOf(addr, forMatch.index);
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Received Recipient (for)',
            partType: 'received_rcpt',
            originalText: addr,
            startInRawValue: addrPos,
            endInRawValue: addrPos + addr.length,
            suggestedTag: '[email]',
            alternatives: [{ tag: '[email]', label: '[email] — Recipient email address' }],
            autoEligible: true,
            confidence: 'high',
            reason: 'Received "for <...>" recipient maps to [email]',
          });
        }
        const ipMatch = rv.match(IPV4_RE);
        if (ipMatch) {
          const ipVal = ipMatch[0];
          const ipPos = rv.indexOf(ipVal);
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Received IPv4',
            partType: 'received_ip',
            originalText: ipVal,
            startInRawValue: ipPos,
            endInRawValue: ipPos + ipVal.length,
            suggestedTag: '[ip]',
            alternatives: [
              { tag: '[ip]', label: '[ip] — Sending server IP' },
              { tag: '[rdns]', label: '[rdns] — Sending IP rDNS' },
            ],
            autoEligible: false,
            confidence: 'medium',
            reason: 'Optional IPv4 mapping in restored Received header',
          });
        }
        continue;
      }

      // FIXED TECHNICAL MIME HEADERS: NEVER auto-replaced in Replace All!
      // Optional opt-in in Manual Selection ONLY for safe non-multipart charset / transfer-encoding.
      if (low === 'mime-version' || low === 'content-disposition' || low === 'content-language') {
        continue;
      }
      if (low === 'content-type') {
        const isMulti = /multipart\//i.test(rv) || /boundary\s*=/i.test(rv);
        if (!isMulti) {
          const csMatch = rv.match(/(charset\s*=\s*"?)([^";\s\r\n]+)/i);
          if (csMatch) {
            const valStart = csMatch.index + csMatch[1].length;
            pushCand({
              blockId: block.id,
              headerName: block.name,
              fieldLabel: 'Charset (Technical — Opt-in)',
              partType: 'charset',
              originalText: csMatch[2],
              startInRawValue: valStart,
              endInRawValue: valStart + csMatch[2].length,
              suggestedTag: '[charset]',
              alternatives: [{ tag: '[charset]', label: '[charset] — Send Page Charset dropdown' }],
              autoEligible: false,
              confidence: 'medium',
              reason: 'Technical MIME charset — preserved in Replace All; optional in Manual Selection',
            });
          }
        }
        continue;
      }
      if (low === 'content-transfer-encoding') {
        const trimmed = rv.trim();
        if (/^(?:7bit|8bit|quoted-printable|base64)$/i.test(trimmed)) {
          const lead = rv.length - rv.trimStart().length;
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: 'Transfer Encoding (Technical — Opt-in)',
            partType: 'transfer_encoding',
            originalText: trimmed,
            startInRawValue: lead,
            endInRawValue: lead + trimmed.length,
            suggestedTag: '[content_transfer_encoding]',
            alternatives: [
              { tag: '[content_transfer_encoding]', label: '[content_transfer_encoding] — Send Page Transf Enc dropdown' },
            ],
            autoEligible: false,
            confidence: 'medium',
            reason: 'Technical MIME encoding — preserved in Replace All; optional in Manual Selection',
          });
        }
        continue;
      }

      // Other preserved headers (List-Id, List-Owner, List-Help, custom sender X-* headers):
      // Only map occurrences of the detected sender domain (confident mapping, never random guesses!)
      if (senderDomain && senderDomain.includes('.')) {
        const domRe = new RegExp('(?<![A-Za-z0-9\\-])' + escapeRegExp(senderDomain) + '(?![A-Za-z0-9\\-])', 'gi');
        const isStandardListHeader = low === 'list-id' || low === 'list-owner' || low === 'list-help' || low === 'list-archive';
        let dm;
        while ((dm = domRe.exec(rv)) !== null) {
          pushCand({
            blockId: block.id,
            headerName: block.name,
            fieldLabel: isStandardListHeader ? 'List Sender Domain' : 'Sender Domain Reference',
            partType: 'sender_domain',
            originalText: dm[0],
            startInRawValue: dm.index,
            endInRawValue: dm.index + dm[0].length,
            suggestedTag: '[domain]',
            alternatives: [
              { tag: '[domain]', label: '[domain] — Sending domain' },
              { tag: '[custom_domain]', label: '[custom_domain] — Custom VMTA domain' },
              { tag: '[static_domain]', label: '[static_domain] — Static domain' },
              { tag: '[rdns]', label: '[rdns] — Sending IP rDNS' },
            ],
            autoEligible: isStandardListHeader,
            confidence: isStandardListHeader ? 'high' : 'medium',
            reason: isStandardListHeader
              ? `Detected sender domain (${senderDomain}) maps to [domain]`
              : `Custom header mentions sender domain (${senderDomain}) — opt-in in Manual Selection`,
          });
        }
      }
    }

    return candidates;
  }

  // -------------------------------------------------------------------
  // 6. CUSTOM REPLACEMENT RULES & DETERMINISTIC PIPELINE ENGINE
  //    - Strict overlap & conflict prevention (never corrupts inserted tags)
  //    - Protects MIME technical headers from wildcard (*) rules
  // -------------------------------------------------------------------
  function loadCustomRules() {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(LS_CUSTOM_RULES_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveCustomRules(rules) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(LS_CUSTOM_RULES_KEY, JSON.stringify(rules || []));
    } catch (_) {}
  }

  function ruleMatchesHeader(rule, block, classification) {
    const pat = String(rule.headerPattern || '*').trim().toLowerCase();
    if (!pat || pat === '*' || pat === 'any') {
      // Protect technical MIME headers from wildcard rules unless explicitly targeted
      if (classification && classification.protectedTechnical) return false;
      return true;
    }
    return block.lower === pat;
  }

  function findRuleSpans(rule, block, senderDomain) {
    const rv = block.rawValue || '';
    if (!rv) return { spans: [], error: null };
    const matchType = rule.matchType || 'contains';
    const val = String(rule.matchValue || '');
    const spans = [];

    if (matchType === 'exact') {
      if (!val) return { spans: [], error: null };
      const trimmed = rv.trim();
      if (trimmed.toLowerCase() === val.trim().toLowerCase()) {
        const lead = rv.length - rv.trimStart().length;
        spans.push({ start: lead, end: lead + trimmed.length, matched: trimmed });
      }
      return { spans, error: null };
    }

    if (matchType === 'contains') {
      if (!val) return { spans: [], error: null };
      const re = new RegExp(escapeRegExp(val), 'gi');
      let m;
      while ((m = re.exec(rv)) !== null) {
        if (!m[0]) break;
        spans.push({ start: m.index, end: m.index + m[0].length, matched: m[0] });
      }
      return { spans, error: null };
    }

    if (matchType === 'email') {
      const re = new RegExp(EMAIL_ADDR_RE.source, 'g');
      let m;
      while ((m = re.exec(rv)) !== null) {
        if (val && !m[0].toLowerCase().includes(val.toLowerCase())) continue;
        spans.push({ start: m.index, end: m.index + m[0].length, matched: m[0] });
      }
      return { spans, error: null };
    }

    if (matchType === 'domain') {
      const targetDom = (val || senderDomain || '').trim().toLowerCase();
      if (!targetDom) return { spans: [], error: null };
      const re = new RegExp('(?<![A-Za-z0-9\\-])' + escapeRegExp(targetDom) + '(?![A-Za-z0-9\\-])', 'gi');
      let m;
      while ((m = re.exec(rv)) !== null) {
        spans.push({ start: m.index, end: m.index + m[0].length, matched: m[0] });
      }
      return { spans, error: null };
    }

    if (matchType === 'regex') {
      if (!val) return { spans: [], error: null };
      try {
        const re = new RegExp(val, 'gi');
        let m;
        let guard = 0;
        while ((m = re.exec(rv)) !== null && guard++ < 200) {
          if (m[0].length === 0) {
            re.lastIndex++;
            continue;
          }
          spans.push({ start: m.index, end: m.index + m[0].length, matched: m[0] });
        }
        return { spans, error: null };
      } catch (err) {
        return { spans: [], error: `Invalid regex "${val}": ${err.message}` };
      }
    }

    return { spans: [], error: null };
  }

  function findExistingTagIntervals(text) {
    const intervals = [];
    const re = new RegExp(ANY_BRACKET_TAG_RE.source, 'g');
    let m;
    while ((m = re.exec(text)) !== null) {
      if (isValidAppTag(m[0])) {
        intervals.push({ start: m.index, end: m.index + m[0].length });
      }
    }
    return intervals;
  }

  function overlapsAny(start, end, intervals) {
    for (const iv of intervals) {
      if (start < iv.end && end > iv.start) return true;
    }
    return false;
  }

  function computeResult(params) {
    const {
      originalBlocks = [],
      classifications = {},
      ispRemovalEnabled = true, // when false, ISP headers stay kept unless manually removed in userKeepOverrides
      userKeepOverrides = {},   // { [blockId]: 'keep' | 'remove' }
      mode = 'replace_all',     // 'none' | 'replace_all' | 'manual' | 'custom_only'
      candidates = [],
      manualSelections = {},    // { [candId]: boolean }
      manualTagOverrides = {},  // { [candId]: string }
      customRules = [],
      applyCustomWithMode = true,
      customRuleSoloId = null,
      preferredEol = '\n',
      senderDomain = '',
    } = params || {};

    const detectedDom = senderDomain || detectSenderDomain(originalBlocks);
    const candsByBlock = {};
    for (const c of candidates) {
      if (!candsByBlock[c.blockId]) candsByBlock[c.blockId] = [];
      candsByBlock[c.blockId].push(c);
    }

    const activeRules = customRuleSoloId
      ? customRules.filter((r) => r.id === customRuleSoloId)
      : (mode === 'custom_only' || (mode !== 'none' && applyCustomWithMode)
          ? customRules.filter((r) => r.enabled !== false)
          : []);

    const ruleErrors = {};
    const ruleHitCounts = {};
    for (const r of customRules) ruleHitCounts[r.id] = 0;

    const rows = [];
    const outputLines = [];
    let keptCount = 0;
    let removedCount = 0;
    let restoredCount = 0;
    let modifiedCount = 0;
    let replacementCount = 0;
    let customRuleHits = 0;
    const allTagsUsed = new Set();

    for (const block of originalBlocks) {
      const cls = classifications[block.id] || classifyHeader(block);
      const override = userKeepOverrides[block.id];
      const baseAction = ispRemovalEnabled ? cls.action : 'keep';
      const finalAction = override || baseAction;
      const isOverridden = !!override && override !== baseAction;

      if (finalAction === 'remove') {
        removedCount++;
        rows.push({
          block,
          classification: cls,
          status: 'removed',
          overridden: isOverridden,
          originalRaw: block.raw,
          modifiedRaw: '',
          appliedEdits: [],
          insertedTags: [],
        });
        continue;
      }

      keptCount++;
      if (ispRemovalEnabled && cls.action === 'remove' && finalAction === 'keep') {
        restoredCount++;
      }

      // Collect non-overlapping replacement edits on block.rawValue
      const takenIntervals = findExistingTagIntervals(block.rawValue);
      const edits = [];

      // A) Built-in candidates (Replace All or Manual Selection)
      if (mode !== 'none' && mode !== 'custom_only' && !customRuleSoloId) {
        const blkCands = candsByBlock[block.id] || [];
        for (const c of blkCands) {
          const isSelected =
            mode === 'replace_all'
              ? c.autoEligible === true && manualSelections[c.id] !== false
              : manualSelections[c.id] === true;
          if (!isSelected) continue;
          const replacement = (manualTagOverrides[c.id] || c.suggestedTag || '').trim();
          if (!replacement) continue;
          const valid = validateReplacementTemplate(replacement);
          if (!valid.ok) continue;
          if (overlapsAny(c.startInRawValue, c.endInRawValue, takenIntervals)) continue;

          takenIntervals.push({ start: c.startInRawValue, end: c.endInRawValue });
          edits.push({
            start: c.startInRawValue,
            end: c.endInRawValue,
            originalText: c.originalText,
            replacement,
            source: mode === 'replace_all' ? 'auto' : 'manual',
            label: c.fieldLabel,
            candId: c.id,
          });
        }
      }

      // B) Custom Replacement Rules
      for (const rule of activeRules) {
        const rep = String(rule.replacementTag || '').trim();
        const valid = validateReplacementTemplate(rep);
        if (!valid.ok) {
          ruleErrors[rule.id] = valid.error;
          continue;
        }
        if (!ruleMatchesHeader(rule, block, cls)) continue;
        const { spans, error } = findRuleSpans(rule, block, detectedDom);
        if (error) {
          ruleErrors[rule.id] = error;
          continue;
        }
        for (const sp of spans) {
          if (overlapsAny(sp.start, sp.end, takenIntervals)) continue;
          takenIntervals.push({ start: sp.start, end: sp.end });
          edits.push({
            start: sp.start,
            end: sp.end,
            originalText: sp.matched,
            replacement: rep,
            source: 'custom-rule',
            label: rule.name || `Rule (${rule.headerPattern || '*'})`,
            ruleId: rule.id,
          });
          ruleHitCounts[rule.id] = (ruleHitCounts[rule.id] || 0) + 1;
          customRuleHits++;
        }
      }

      // Apply edits right-to-left so earlier indices never shift
      edits.sort((a, b) => a.start - b.start);
      let newRawValue = block.rawValue;
      for (let i = edits.length - 1; i >= 0; i--) {
        const e = edits[i];
        newRawValue = newRawValue.slice(0, e.start) + e.replacement + newRawValue.slice(e.end);
      }

      const modifiedRaw = formatBlockRaw(block, newRawValue);
      const isModified = edits.length > 0 && modifiedRaw !== block.raw;
      const insertedTags = [];
      for (const e of edits) {
        for (const t of extractAppTags(e.replacement)) {
          insertedTags.push(t);
          allTagsUsed.add(t);
        }
      }
      // Also count pre-existing tags in final output for overall tag count
      for (const t of extractAppTags(modifiedRaw)) {
        allTagsUsed.add(t);
      }

      if (isModified) {
        modifiedCount++;
        replacementCount += edits.length;
      }

      outputLines.push(modifiedRaw);
      rows.push({
        block,
        classification: cls,
        status: isModified ? 'modified' : 'unchanged',
        overridden: isOverridden,
        originalRaw: block.raw,
        modifiedRaw,
        appliedEdits: edits,
        insertedTags,
      });
    }

    const outputText = outputLines.join(preferredEol || '\n');

    return {
      outputText,
      rows,
      ruleErrors,
      ruleHitCounts,
      stats: {
        originalCount: originalBlocks.length,
        keptCount,
        removedCount,
        restoredCount,
        modifiedCount,
        replacementCount,
        customRuleHits,
        tagCount: allTagsUsed.size,
        tagsUsed: Array.from(allTagsUsed),
      },
    };
  }

  // -------------------------------------------------------------------
  // 6b. EMAIL AUTHENTICATION INSPECTOR (SPF, DKIM, DMARC, ARC, IPRev, Spam)
  //     Parses Authentication-Results, ARC-Authentication-Results,
  //     Received-SPF, DKIM-Signature, ARC-Seal, EOP/Forefront & Vade/Spam.
  // -------------------------------------------------------------------
  function normAuthStatus(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return 'not_found';
    if (s === 'pass' || s === 'bestguesspass') return s;
    if (s === 'fail' || s === 'hardfail') return 'fail';
    if (s === 'softfail') return 'softfail';
    if (s === 'neutral') return 'neutral';
    if (s === 'none') return 'none';
    if (s === 'temperror') return 'temperror';
    if (s === 'permerror') return 'permerror';
    if (s === 'policy') return 'policy';
    if (s === 'softpass') return 'softpass';
    return s;
  }

  function extractAuthKv(clause, key) {
    const re = new RegExp('(?:^|[\\s(;,])' + escapeRegExp(key) + '\\s*=\\s*([^\\s;)]+)', 'i');
    const m = clause.match(re);
    return m ? m[1].replace(/^["'@]+|["']+$/g, '') : '';
  }

  function extractAuthKvRaw(clause, key) {
    const re = new RegExp('(?:^|[\\s(;,])' + escapeRegExp(key) + '\\s*=\\s*([^\\s;)]+)', 'i');
    const m = clause.match(re);
    return m ? m[1].replace(/^["']+|["']+$/g, '') : '';
  }

  function parseAuthResultsClauseList(unfolded, isArc) {
    // Strip parenthesized comments carefully for key extraction while keeping raw text
    const parts = unfolded.split(';').map((p) => p.trim()).filter(Boolean);
    let idx = 0;
    let arcInstance = '';
    if (isArc && parts[idx] && /^i\s*=\s*\d+$/i.test(parts[idx])) {
      arcInstance = parts[idx].replace(/\s+/g, '');
      idx++;
    }
    const server = parts[idx] || '';
    if (server && !/^(?:spf|dkim|dmarc|arc|iprev|compauth|sender-id|auth)\s*=/i.test(server)) {
      idx++;
    }

    const hop = {
      server: server && !/=/.test(server) ? server : '',
      arcInstance,
      spf: null,
      dkimList: [],
      dmarc: null,
      arc: null,
      iprev: null,
      compauth: null,
    };

    for (let i = idx; i < parts.length; i++) {
      const c = parts[i];
      const spfM = c.match(/\bspf\s*=\s*([A-Za-z]+)/i);
      if (spfM) {
        const parenM = c.match(/\(([^)]+)\)/);
        hop.spf = {
          status: normAuthStatus(spfM[1]),
          mailFrom: extractAuthKvRaw(c, 'smtp.mailfrom') || extractAuthKvRaw(c, 'envelope-from'),
          helo: extractAuthKvRaw(c, 'smtp.helo'),
          clientIp: extractAuthKvRaw(c, 'client-ip') || extractAuthKvRaw(c, 'ip'),
          note: parenM ? parenM[1].trim() : '',
          rawClause: c,
        };
      }
      const dkimM = c.match(/\bdkim\s*=\s*([A-Za-z]+)/i);
      if (dkimM) {
        const parenM = c.match(/\(([^)]+)\)/);
        const hdrD = extractAuthKv(c, 'header.d');
        const hdrI = extractAuthKvRaw(c, 'header.i');
        const domain = hdrD || (hdrI.includes('@') ? hdrI.split('@').pop() : hdrI);
        hop.dkimList.push({
          status: normAuthStatus(dkimM[1]),
          domain,
          identity: hdrI,
          selector: extractAuthKvRaw(c, 'header.s'),
          sigSnippet: extractAuthKvRaw(c, 'header.b'),
          note: parenM ? parenM[1].trim() : '',
          rawClause: c,
        });
      }
      const dmarcM = c.match(/\bdmarc\s*=\s*([A-Za-z]+)/i);
      if (dmarcM) {
        const parenM = c.match(/\(([^)]+)\)/);
        const policyM = c.match(/\bp\s*=\s*([A-Za-z]+)/i);
        const spM = c.match(/\bsp\s*=\s*([A-Za-z]+)/i);
        const disM = c.match(/\bdis\s*=\s*([A-Za-z]+)/i);
        hop.dmarc = {
          status: normAuthStatus(dmarcM[1]),
          headerFrom: extractAuthKv(c, 'header.from'),
          policy: policyM ? policyM[1].toUpperCase() : '',
          subPolicy: spM ? spM[1].toUpperCase() : '',
          disposition: disM ? disM[1].toLowerCase() : '',
          action: extractAuthKvRaw(c, 'action'),
          note: parenM ? parenM[1].trim() : '',
          rawClause: c,
        };
      }
      const arcM = c.match(/\barc\s*=\s*([A-Za-z]+)/i);
      if (arcM) {
        hop.arc = { status: normAuthStatus(arcM[1]), rawClause: c };
      }
      const iprevM = c.match(/\biprev\s*=\s*([A-Za-z]+)/i);
      if (iprevM) {
        hop.iprev = {
          status: normAuthStatus(iprevM[1]),
          ip: extractAuthKvRaw(c, 'policy.iprev') || extractAuthKvRaw(c, 'ip'),
          rawClause: c,
        };
      }
      const compM = c.match(/\bcompauth\s*=\s*([A-Za-z]+)/i);
      if (compM) {
        hop.compauth = {
          status: normAuthStatus(compM[1]),
          reason: extractAuthKvRaw(c, 'reason'),
          rawClause: c,
        };
      }
    }
    return hop;
  }

  function parseEmailAuthentication(blocks) {
    const list = Array.isArray(blocks) ? blocks : [];
    const hops = [];
    const receivedSpfList = [];
    const dkimSignatures = [];
    const arcSeals = [];
    const spamSignals = [];
    let headerFromDomain = '';

    for (const b of list) {
      if (b.isMalformed) continue;
      const low = b.lower;
      const val = b.unfoldedValue || '';

      if (low === 'from' && !headerFromDomain) {
        const m = val.match(/@([A-Za-z0-9.\-]+\.[A-Za-z]{2,})/);
        if (m) headerFromDomain = m[1].toLowerCase();
      }

      if (
        low === 'authentication-results' ||
        low === 'x-original-authentication-results' ||
        low === 'arc-authentication-results'
      ) {
        const isArc = low === 'arc-authentication-results';
        const parsed = parseAuthResultsClauseList(val, isArc);
        hops.push({
          headerName: b.name,
          isArc,
          isPrimary: low === 'authentication-results',
          ...parsed,
          raw: b.raw,
        });
      } else if (low === 'received-spf') {
        const m = val.match(/^([A-Za-z]+)/);
        const status = m ? normAuthStatus(m[1]) : 'not_found';
        const ipM = val.match(/client-ip=([^\s;]+)/i);
        const envM = val.match(/envelope-from=([^\s;]+)/i);
        const domM = val.match(/domain of ([^\s)]+)/i);
        receivedSpfList.push({
          status,
          clientIp: ipM ? ipM[1] : '',
          mailFrom: envM ? envM[1] : domM ? domM[1] : '',
          detail: val,
          raw: b.raw,
        });
      } else if (low === 'dkim-signature') {
        const dM = val.match(/(?:^|;\s*)d=([^;\s]+)/i);
        const sM = val.match(/(?:^|;\s*)s=([^;\s]+)/i);
        const aM = val.match(/(?:^|;\s*)a=([^;\s]+)/i);
        dkimSignatures.push({
          domain: dM ? dM[1] : '',
          selector: sM ? sM[1] : '',
          algo: aM ? aM[1] : '',
          raw: b.raw,
        });
      } else if (low === 'arc-seal') {
        const iM = val.match(/(?:^|;\s*)i=(\d+)/i);
        const cvM = val.match(/(?:^|;\s*)cv=([^;\s]+)/i);
        const dM = val.match(/(?:^|;\s*)d=([^;\s]+)/i);
        arcSeals.push({
          instance: iM ? Number(iM[1]) : arcSeals.length + 1,
          cv: cvM ? cvM[1].toLowerCase() : '',
          domain: dM ? dM[1] : '',
        });
      } else if (low === 'x-forefront-antispam-report') {
        const sclM = val.match(/SCL:([^;]+)/i);
        const sfvM = val.match(/SFV:([^;]+)/i);
        const cipM = val.match(/CIP:([^;]+)/i);
        const ctryM = val.match(/CTRY:([^;]+)/i);
        if (sclM) spamSignals.push({ label: 'Microsoft SCL', value: sclM[1].trim() });
        if (sfvM) spamSignals.push({ label: 'Forefront SFV', value: sfvM[1].trim() });
        if (cipM) spamSignals.push({ label: 'Connecting IP', value: cipM[1].trim() });
        if (ctryM) spamSignals.push({ label: 'Origin Country', value: ctryM[1].trim() });
      } else if (low === 'x-microsoft-antispam') {
        const bclM = val.match(/BCL:([^;]+)/i);
        if (bclM) spamSignals.push({ label: 'Microsoft BCL', value: bclM[1].trim() });
      } else if (low === 'x-vr-spamstate' || low === 'x-vadesecure-score' || low === 'x-spam-status') {
        spamSignals.push({ label: b.name, value: val.slice(0, 90) });
      }
    }

    // Prefer primary Authentication-Results over ARC-Authentication-Results over Received-SPF
    const orderedHops = [
      ...hops.filter((h) => h.isPrimary),
      ...hops.filter((h) => !h.isPrimary && !h.isArc),
      ...hops.filter((h) => h.isArc),
    ];

    let spf = { status: 'not_found', mailFrom: '', helo: '', clientIp: '', note: '', source: '' };
    for (const h of orderedHops) {
      if (h.spf) {
        spf = { ...h.spf, source: `${h.headerName}${h.server ? ' (' + h.server + ')' : ''}` };
        break;
      }
    }
    if (spf.status === 'not_found' && receivedSpfList.length > 0) {
      const r0 = receivedSpfList[0];
      spf = {
        status: r0.status,
        mailFrom: r0.mailFrom,
        helo: '',
        clientIp: r0.clientIp,
        note: r0.detail.slice(0, 140),
        source: 'Received-SPF',
      };
    }

    let dkim = { status: 'not_found', domain: '', identity: '', selector: '', note: '', source: '', results: [] };
    for (const h of orderedHops) {
      if (h.dkimList && h.dkimList.length > 0) {
        const best = h.dkimList.find((d) => d.status === 'pass') || h.dkimList[0];
        dkim = {
          ...best,
          source: `${h.headerName}${h.server ? ' (' + h.server + ')' : ''}`,
          results: h.dkimList,
        };
        break;
      }
    }
    if (dkim.status === 'not_found' && dkimSignatures.length > 0) {
      dkim = {
        status: 'signed',
        domain: dkimSignatures[0].domain,
        identity: '',
        selector: dkimSignatures[0].selector,
        note: 'DKIM-Signature present (no receiving Authentication-Results verdict found)',
        source: 'DKIM-Signature',
        results: [],
      };
    }

    let dmarc = { status: 'not_found', headerFrom: headerFromDomain, policy: '', subPolicy: '', disposition: '', action: '', note: '', source: '' };
    for (const h of orderedHops) {
      if (h.dmarc) {
        dmarc = { ...h.dmarc, source: `${h.headerName}${h.server ? ' (' + h.server + ')' : ''}` };
        break;
      }
    }

    let iprev = null;
    let compauth = null;
    let arcVerdict = null;
    for (const h of orderedHops) {
      if (!iprev && h.iprev) iprev = h.iprev;
      if (!compauth && h.compauth) compauth = h.compauth;
      if (!arcVerdict && h.arc) arcVerdict = h.arc;
    }
    if (!spf.clientIp && iprev && iprev.ip) {
      spf.clientIp = iprev.ip;
    }

    const arc = {
      status: arcVerdict ? arcVerdict.status : arcSeals.length > 0 ? (arcSeals[0].cv || 'present') : 'not_found',
      sealCount: arcSeals.length,
      seals: arcSeals,
    };

    const primaryServer = orderedHops[0]?.server || '';
    const hasAuthHeaders =
      hops.length > 0 || receivedSpfList.length > 0 || dkimSignatures.length > 0 || arcSeals.length > 0;

    return {
      hasAuthHeaders,
      primaryServer,
      headerFromDomain,
      spf,
      dkim,
      dmarc,
      arc,
      iprev,
      compauth,
      spamSignals,
      dkimSignatures,
      receivedSpfList,
      hops,
    };
  }

  // -------------------------------------------------------------------
  // 7. HTML ESCAPING & DIFF RENDER HELPERS (Browser UI)
  // -------------------------------------------------------------------
  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function highlightAppTagsHtml(text) {
    // Escapes HTML and highlights only real Main App dynamic tags in crisp badges
    const str = String(text || '');
    const re = new RegExp(ANY_BRACKET_TAG_RE.source, 'g');
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(str)) !== null) {
      out += escHtml(str.slice(last, m.index));
      if (isValidAppTag(m[0])) {
        out += `<mark class="hsm-tag-hl">${escHtml(m[0])}</mark>`;
      } else {
        out += escHtml(m[0]);
      }
      last = m.index + m[0].length;
    }
    out += escHtml(str.slice(last));
    return out;
  }

  function renderOriginalWithHighlights(block, appliedEdits) {
    const prefix = block.isMalformed ? '' : `<span class="hsm-hdr-key">${escHtml(block.name + (block.separator || ': '))}</span>`;
    if (!appliedEdits || appliedEdits.length === 0) {
      return prefix + escHtml(block.rawValue);
    }
    const rv = block.rawValue;
    let out = prefix;
    let pos = 0;
    for (const e of appliedEdits) {
      out += escHtml(rv.slice(pos, e.start));
      out += `<mark class="hsm-old-hl" title="${escHtml(e.label)}">${escHtml(rv.slice(e.start, e.end))}</mark>`;
      pos = e.end;
    }
    out += escHtml(rv.slice(pos));
    return out;
  }

  function renderModifiedWithHighlights(block, appliedEdits) {
    const prefix = block.isMalformed ? '' : `<span class="hsm-hdr-key">${escHtml(block.name + (block.separator || ': '))}</span>`;
    if (!appliedEdits || appliedEdits.length === 0) {
      return prefix + highlightAppTagsHtml(block.rawValue);
    }
    const rv = block.rawValue;
    let out = prefix;
    let pos = 0;
    for (const e of appliedEdits) {
      out += highlightAppTagsHtml(rv.slice(pos, e.start));
      out += `<span class="hsm-new-hl" title="${escHtml(e.label)}">${highlightAppTagsHtml(e.replacement)}</span>`;
      pos = e.end;
    }
    out += highlightAppTagsHtml(rv.slice(pos));
    return out;
  }

  function buildTagSelectOptionsHtml(selectedTag, extraAlternatives) {
    const seen = new Set();
    let html = '';

    if (extraAlternatives && extraAlternatives.length > 0) {
      html += `<optgroup label="Recommended for This Field">`;
      for (const alt of extraAlternatives) {
        if (seen.has(alt.tag)) continue;
        seen.add(alt.tag);
        const sel = alt.tag === selectedTag ? ' selected' : '';
        html += `<option value="${escHtml(alt.tag)}"${sel}>${escHtml(alt.label || alt.tag)}</option>`;
      }
      html += `</optgroup>`;
    }

    for (const grp of APP_TAG_REGISTRY) {
      let opts = '';
      for (const item of grp.tags) {
        if (seen.has(item.tag)) continue;
        seen.add(item.tag);
        const sel = item.tag === selectedTag ? ' selected' : '';
        opts += `<option value="${escHtml(item.tag)}"${sel}>${escHtml(item.tag)} — ${escHtml(item.desc)}</option>`;
      }
      if (opts) {
        html += `<optgroup label="${escHtml(grp.group)}">${opts}</optgroup>`;
      }
    }

    if (selectedTag && !seen.has(selectedTag)) {
      html = `<option value="${escHtml(selectedTag)}" selected>${escHtml(selectedTag)} (Custom pattern)</option>` + html;
    }
    return html;
  }

  function categoryBadgeClass(cat) {
    const c = String(cat || '').toLowerCase();
    if (c.includes('routing')) return 'hsm-cat-routing';
    if (c.includes('auth')) return 'hsm-cat-auth';
    if (c.includes('spam') || c.includes('security')) return 'hsm-cat-spam';
    if (c.includes('isp') || c.includes('diagnostic')) return 'hsm-cat-isp';
    if (c.includes('esp') || c.includes('mta')) return 'hsm-cat-esp';
    if (c.includes('mime')) return 'hsm-cat-mime';
    if (c.includes('core')) return 'hsm-cat-core';
    if (c.includes('list')) return 'hsm-cat-list';
    if (c.includes('client') || c.includes('mozilla') || c.includes('export')) return 'hsm-cat-client';
    if (c.includes('custom')) return 'hsm-cat-custom';
    return 'hsm-cat-neutral';
  }

  // -------------------------------------------------------------------
  // 8. MODAL CONTROLLER (Side-by-Side Workspace + Right-Side Control Menu)
  //    - Opens directly in Side-by-Side View (Original | Modified) + Right Menu
  //    - Right Control Menu: 1-Click Remove All ISP, Manual ISP Picker,
  //      Replace with App Tags (+ Manual Select & Custom Rules), Auth Inspector
  //    - Non-destructive until Apply; Reset & Cancel always protect original
  // -------------------------------------------------------------------
  let overlayEl = null;
  let activeState = null;

  function authStatusMeta(status) {
    const s = String(status || 'not_found').toLowerCase();
    if (s === 'pass' || s === 'bestguesspass') return { label: s === 'bestguesspass' ? 'BESTGUESS PASS' : 'PASS', cls: 'hsm-auth-pass' };
    if (s === 'fail' || s === 'permerror') return { label: s.toUpperCase(), cls: 'hsm-auth-fail' };
    if (s === 'softfail' || s === 'temperror' || s === 'softpass') return { label: s.toUpperCase(), cls: 'hsm-auth-warn' };
    if (s === 'none' || s === 'neutral' || s === 'signed' || s === 'present') return { label: s.toUpperCase(), cls: 'hsm-auth-none' };
    return { label: 'N/A', cls: 'hsm-auth-na' };
  }

  function initStudioState(opts) {
    const initialRaw = String(opts.initialValue || '');
    const splitCheck = splitEmailHeaderBody(initialRaw);
    const hasAttachedBody = splitCheck.ok;
    const workingHeaderSource = hasAttachedBody ? splitCheck.headers : initialRaw;
    const preferredEol = detectPreferredEol(workingHeaderSource);
    const originalBlocks = parseHeaderBlocks(workingHeaderSource);
    const classifications = classifyHeaders(originalBlocks);
    const senderDomain = detectSenderDomain(originalBlocks);
    const candidates = detectReplaceableValues(originalBlocks, { senderDomain });
    const authReport = parseEmailAuthentication(originalBlocks);

    const manualSelections = {};
    for (const c of candidates) {
      manualSelections[c.id] = false;
    }

    return {
      opts,
      initialSnapshot: initialRaw,        // Immutable snapshot for Reset
      rawInputText: initialRaw,
      workingHeaderSource,
      attachedBodyInfo: hasAttachedBody ? splitCheck : null,
      bodyDismissed: false,
      preferredEol,
      originalBlocks,
      classifications,
      senderDomain,
      candidates,
      authReport,
      ispRemovalEnabled: false,           // 1-click "Remove All ISP Headers" toggle
      userKeepOverrides: {},              // { [blockId]: 'keep' | 'remove' }
      activeWorkspace: 'side_by_side',    // 'side_by_side' | 'isp_picker' | 'replacement' | 'auth'
      sideViewStyle: 'raw',               // 'raw' | 'diff' | 'edit'
      manualDirectText: null,             // Non-null when user hand-edits Modified pane directly
      clsFilter: 'all',                   // 'all' | 'isp' | 'removed' | 'kept'
      clsSearch: '',
      expandedBlocks: {},                 // { [blockId]: true }
      replaceMode: 'none',                // 'none' | 'replace_all' | 'manual' | 'custom_only'
      manualSelections,                   // { [candId]: boolean }
      replaceAllOverrides: {},            // { [candId]: false }
      manualTagOverrides: {},             // { [candId]: tagString }
      customRules: loadCustomRules(),
      applyCustomWithMode: true,
      customRuleSoloId: null,
      editingRuleId: null,
      showRawEditor: false,
      ruleFormError: '',
      statusNotice: '',
    };
  }

  function rebuildFromRawText(st, newRawText) {
    st.rawInputText = String(newRawText || '');
    const splitCheck = splitEmailHeaderBody(st.rawInputText);
    st.attachedBodyInfo = splitCheck.ok ? splitCheck : null;
    st.bodyDismissed = false;
    st.workingHeaderSource = splitCheck.ok ? splitCheck.headers : st.rawInputText;
    st.preferredEol = detectPreferredEol(st.workingHeaderSource);
    st.originalBlocks = parseHeaderBlocks(st.workingHeaderSource);
    st.classifications = classifyHeaders(st.originalBlocks);
    st.senderDomain = detectSenderDomain(st.originalBlocks);
    st.candidates = detectReplaceableValues(st.originalBlocks, { senderDomain: st.senderDomain });
    st.authReport = parseEmailAuthentication(st.originalBlocks);
    st.ispRemovalEnabled = false;
    st.userKeepOverrides = {};
    st.manualDirectText = null;
    st.expandedBlocks = {};
    st.replaceMode = 'none';
    st.replaceAllOverrides = {};
    st.manualTagOverrides = {};
    st.manualSelections = {};
    for (const c of st.candidates) st.manualSelections[c.id] = false;
  }

  function getActiveResult(st) {
    const selMap = st.replaceMode === 'replace_all' ? st.replaceAllOverrides : st.manualSelections;
    const computed = computeResult({
      originalBlocks: st.originalBlocks,
      classifications: st.classifications,
      ispRemovalEnabled: st.ispRemovalEnabled,
      userKeepOverrides: st.userKeepOverrides,
      mode: st.replaceMode,
      candidates: st.candidates,
      manualSelections: selMap,
      manualTagOverrides: st.manualTagOverrides,
      customRules: st.customRules,
      applyCustomWithMode: st.applyCustomWithMode,
      customRuleSoloId: st.customRuleSoloId,
      preferredEol: st.preferredEol,
      senderDomain: st.senderDomain,
    });
    if (st.manualDirectText !== null) {
      const directBlocks = parseHeaderBlocks(st.manualDirectText).filter((b) => !b.isMalformed && b.name);
      const directTags = Array.from(new Set(extractAppTags(st.manualDirectText)));
      return {
        ...computed,
        outputText: st.manualDirectText,
        isDirectEdited: true,
        stats: {
          ...computed.stats,
          keptCount: directBlocks.length,
          tagCount: directTags.length,
          tagsUsed: directTags,
        },
      };
    }
    return { ...computed, isDirectEdited: false };
  }

  function ensureOverlay() {
    if (overlayEl && document.body.contains(overlayEl)) return overlayEl;
    overlayEl = document.createElement('div');
    overlayEl.id = 'hsm-overlay';
    overlayEl.className = 'hsm-overlay';
    overlayEl.hidden = true;
    overlayEl.innerHTML = `<div class="hsm-modal" role="dialog" aria-modal="true" aria-label="Header Studio"></div>`;
    document.body.appendChild(overlayEl);

    overlayEl.addEventListener('click', (e) => {
      if (e.target === overlayEl) closeModal(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && overlayEl && !overlayEl.hidden) {
        e.preventDefault();
        closeModal(false);
      }
    });
    return overlayEl;
  }

  function closeModal(applied) {
    if (!overlayEl) return;
    overlayEl.hidden = true;
    if (!applied && activeState?.opts?.onCancel) {
      try { activeState.opts.onCancel(); } catch (_) {}
    }
    activeState = null;
  }

  function countDetectedIsp(st) {
    let n = 0;
    for (const b of st.originalBlocks) {
      if (st.classifications[b.id]?.action === 'remove') n++;
    }
    return n;
  }

  function countEligibleAutoCandidates(st, res) {
    const keptIds = new Set(res.rows.filter((r) => r.status !== 'removed').map((r) => r.block.id));
    let n = 0;
    for (const c of st.candidates) {
      if (c.autoEligible && keptIds.has(c.blockId)) n++;
    }
    return n;
  }

  function renderRightControlMenu(st, res) {
    const detectedIspCount = countDetectedIsp(st);
    const eligibleTagCount = countEligibleAutoCandidates(st, res);
    const isAllIspRemoved = st.ispRemovalEnabled && Object.keys(st.userKeepOverrides).length === 0 && detectedIspCount > 0;
    const isSomeRemoved = res.stats.removedCount > 0;
    const isTagsActive = st.replaceMode !== 'none' || !!st.customRuleSoloId;
    const isReplaceAllActive = st.replaceMode === 'replace_all' && !st.customRuleSoloId;
    const auth = st.authReport || parseEmailAuthentication(st.originalBlocks);
    const spfM = authStatusMeta(auth.spf.status);
    const dkimM = authStatusMeta(auth.dkim.status);
    const dmarcM = authStatusMeta(auth.dmarc.status);

    return `
      <aside class="hsm-sidebar" aria-label="Header Studio Controls">
        <div class="hsm-side-title">Control Menu</div>

        <!-- Quick One-Click Combo -->
        <button type="button" class="hsm-ctrl-btn hsm-ctrl-combo ${isSomeRemoved && isTagsActive ? 'is-on' : ''}" data-hsm-ctrl="clean-and-tag" title="Remove all ISP/client headers and replace eligible sender values with your app tags in one click">
          <span class="hsm-ctrl-ico">&#9889;</span>
          <span class="hsm-ctrl-txt">
            <strong>Clean ISP + Tag All</strong>
            <small>1-click strip ISP &amp; apply app tags</small>
          </span>
        </button>

        <!-- Group 1: ISP & Client Headers -->
        <div class="hsm-ctrl-group">
          <div class="hsm-ctrl-group-lbl">ISP &amp; Client Headers</div>

          <button type="button" class="hsm-ctrl-btn ${isAllIspRemoved ? 'is-active-green' : isSomeRemoved ? 'is-active-soft' : ''}" data-hsm-ctrl="toggle-remove-isp" ${detectedIspCount === 0 ? 'disabled' : ''}>
            <span class="hsm-ctrl-ico">${isAllIspRemoved ? '&#10003;' : '&#129529;'}</span>
            <span class="hsm-ctrl-txt">
              <strong>${isAllIspRemoved ? 'All ISP Headers Removed' : 'Remove All ISP Headers'}</strong>
              <small>${detectedIspCount === 0 ? 'No ISP headers detected' : isAllIspRemoved ? `${res.stats.removedCount} removed · click to restore` : `${detectedIspCount} ISP / client headers found`}</small>
            </span>
          </button>

          <button type="button" class="hsm-ctrl-btn ${st.activeWorkspace === 'isp_picker' ? 'is-panel-open' : ''}" data-hsm-ctrl="open-isp-picker">
            <span class="hsm-ctrl-ico">&#127899;</span>
            <span class="hsm-ctrl-txt">
              <strong>Choose ISP Headers</strong>
              <small>Manually keep or remove (${res.stats.removedCount} off · ${res.stats.keptCount} kept)</small>
            </span>
          </button>
        </div>

        <!-- Group 2: Dynamic App Tags -->
        <div class="hsm-ctrl-group">
          <div class="hsm-ctrl-group-lbl">App Dynamic Tags</div>

          <button type="button" class="hsm-ctrl-btn ${isReplaceAllActive ? 'is-active-accent' : isTagsActive ? 'is-active-soft' : ''}" data-hsm-ctrl="toggle-replace-tags" ${eligibleTagCount === 0 && !isTagsActive ? 'disabled' : ''}>
            <span class="hsm-ctrl-ico">${isTagsActive ? '&#10003;' : '&#127991;'}</span>
            <span class="hsm-ctrl-txt">
              <strong>${isReplaceAllActive ? 'App Tags Applied' : 'Replace Values with App Tags'}</strong>
              <small>${isTagsActive ? `${res.stats.replacementCount} replaced · click to undo` : `${eligibleTagCount} eligible field${eligibleTagCount === 1 ? '' : 's'} detected`}</small>
            </span>
          </button>

          <div class="hsm-ctrl-subrow">
            <button type="button" class="hsm-ctrl-subbtn ${st.activeWorkspace === 'replacement' && st.replaceMode === 'manual' ? 'is-active' : ''}" data-hsm-ctrl="open-manual-tags" title="Pick individual header values and choose which app tag to insert">Manual Select</button>
            <button type="button" class="hsm-ctrl-subbtn ${st.activeWorkspace === 'replacement' && st.replaceMode === 'custom_only' ? 'is-active' : ''}" data-hsm-ctrl="open-custom-rules" title="Create and manage custom replacement rules">Custom Rules (${st.customRules.length})</button>
          </div>
        </div>

        <!-- Group 3: Authentication Inspector (SPF / DKIM / DMARC) -->
        <div class="hsm-ctrl-group">
          <div class="hsm-ctrl-group-lbl">Email Authentication</div>

          <button type="button" class="hsm-ctrl-btn hsm-ctrl-auth ${st.activeWorkspace === 'auth' ? 'is-panel-open' : ''}" data-hsm-ctrl="open-auth">
            <span class="hsm-ctrl-ico">&#128737;</span>
            <span class="hsm-ctrl-txt">
              <strong>SPF · DKIM · DMARC</strong>
              <small>${auth.hasAuthHeaders ? (auth.primaryServer ? `Verified by ${auth.primaryServer}` : 'Inspect full auth headers') : 'No auth headers in source'}</small>
            </span>
          </button>

          <div class="hsm-auth-mini-strip" data-hsm-ctrl="open-auth" title="Click to view full SPF, DKIM, DMARC & ARC report">
            <span class="hsm-auth-mini ${spfM.cls}"><span>SPF</span><b>${escHtml(spfM.label)}</b></span>
            <span class="hsm-auth-mini ${dkimM.cls}"><span>DKIM</span><b>${escHtml(dkimM.label)}</b></span>
            <span class="hsm-auth-mini ${dmarcM.cls}"><span>DMARC</span><b>${escHtml(dmarcM.label)}</b></span>
          </div>
        </div>

        <!-- Quick Return to Side-by-Side when inside a sub-panel -->
        ${
          st.activeWorkspace !== 'side_by_side'
            ? `<button type="button" class="hsm-ctrl-btn hsm-ctrl-back" data-hsm-ctrl="back-sbs">
                <span class="hsm-ctrl-ico">&larr;</span>
                <span class="hsm-ctrl-txt">
                  <strong>Back to Side-by-Side</strong>
                  <small>Return to Original | Modified view</small>
                </span>
              </button>`
            : ''
        }
      </aside>
    `;
  }

  function renderModal() {
    if (!overlayEl || !activeState) return;
    const st = activeState;
    const res = getActiveResult(st);
    const modal = overlayEl.querySelector('.hsm-modal');

    const prevMainScroll = modal.querySelector('.hsm-main-scroll')?.scrollTop || 0;
    const prevLeftScroll = modal.querySelector('.hsm-orig-scroll')?.scrollTop || 0;
    const prevRightScroll = modal.querySelector('.hsm-mod-scroll')?.scrollTop || 0;

    const attachedBanner =
      st.attachedBodyInfo && !st.bodyDismissed
        ? `<div class="hsm-attached-banner">
            <div class="hsm-attached-info">
              <strong>Complete email source detected:</strong>
              ${st.attachedBodyInfo.headerCount} headers + ${
                st.attachedBodyInfo.bodyLength >= 1024
                  ? (st.attachedBodyInfo.bodyLength / 1024).toFixed(1) + ' KB'
                  : st.attachedBodyInfo.bodyLength + ' B'
              } body (${st.attachedBodyInfo.lineEnding}). Header Studio is safely editing only the headers.
            </div>
            <div class="hsm-attached-actions">
              ${
                typeof st.opts.onSplitBody === 'function'
                  ? `<button type="button" class="hsm-mini-btn hsm-mini-primary" data-hsm-act="send-body-out">Send Body to Email Body Box</button>`
                  : ''
              }
              <button type="button" class="hsm-mini-btn" data-hsm-act="dismiss-body-banner">Dismiss</button>
            </div>
          </div>`
        : '';

    const rawDrawer = st.showRawEditor
      ? `<div class="hsm-raw-drawer">
          <div class="hsm-raw-drawer-hd">
            <span><strong>Source Headers Input</strong> <span class="hsm-muted">(Editing here stays inside Header Studio until you click Apply)</span></span>
            <button type="button" class="hsm-mini-btn" data-hsm-act="toggle-raw">Hide Source</button>
          </div>
          <textarea class="hsm-raw-ta" id="hsm-raw-input-ta" spellcheck="false" placeholder="Paste raw email headers or full email source...">${escHtml(st.rawInputText)}</textarea>
          <div class="hsm-raw-drawer-ft">
            <span class="hsm-muted">Detected sender domain: <code>${escHtml(st.senderDomain || 'none')}</code> · Line endings: <code>${st.preferredEol === '\r\n' ? 'CRLF' : 'LF'}</code></span>
            <button type="button" class="hsm-mini-btn hsm-mini-primary" data-hsm-act="reparse-raw">Re-Analyze Source</button>
          </div>
        </div>`
      : '';

    let workspaceHtml = '';
    if (st.activeWorkspace === 'side_by_side') {
      workspaceHtml = renderSideBySideWorkspace(st, res);
    } else if (st.activeWorkspace === 'isp_picker') {
      workspaceHtml = renderIspPickerWorkspace(st, res);
    } else if (st.activeWorkspace === 'replacement') {
      workspaceHtml = renderReplacementWorkspace(st, res);
    } else if (st.activeWorkspace === 'auth') {
      workspaceHtml = renderAuthInspectorWorkspace(st);
    }

    modal.innerHTML = `
      <div class="hsm-head">
        <div class="hsm-title-wrap">
          <div class="hsm-logo" aria-hidden="true">&#10024;</div>
          <div>
            <h3 class="hsm-title">Header Studio</h3>
            <div class="hsm-sub">Side-by-side header editor, ISP cleanup, dynamic app tags &amp; SPF/DKIM/DMARC inspector</div>
          </div>
        </div>
        <div class="hsm-head-right">
          <div class="hsm-kpi-strip">
            <span class="hsm-kpi" title="Original headers parsed"><strong>${res.stats.originalCount}</strong> Original</span>
            <span class="hsm-kpi hsm-kpi-keep" title="Preserved headers"><strong>${res.stats.keptCount}</strong> Kept</span>
            <span class="hsm-kpi hsm-kpi-rm" title="Removed ISP/client headers"><strong>${res.stats.removedCount}</strong> Removed</span>
            <span class="hsm-kpi hsm-kpi-mod" title="Dynamic tag replacements applied"><strong>${res.stats.replacementCount}</strong> Replaced</span>
            <span class="hsm-kpi hsm-kpi-tag" title="Unique dynamic app tags in output"><strong>${res.stats.tagCount}</strong> Tags</span>
          </div>
          <button type="button" class="hsm-mini-btn ${st.showRawEditor ? 'is-active' : ''}" data-hsm-act="toggle-raw" title="View or paste raw headers inside Studio">Source</button>
          <button type="button" class="hsm-close-x" data-hsm-act="cancel" aria-label="Close">&times;</button>
        </div>
      </div>

      ${attachedBanner}
      ${rawDrawer}

      <div class="hsm-workspace">
        <div class="hsm-main-area">
          ${workspaceHtml}
        </div>
        ${renderRightControlMenu(st, res)}
      </div>

      <div class="hsm-foot">
        <div class="hsm-foot-left">
          <button type="button" class="hsm-btn" data-hsm-act="reset" title="Restore original headers inside Header Studio and clear pending changes">&#8634; Reset</button>
          <button type="button" class="hsm-btn" data-hsm-act="copy-output" title="Copy modified headers to clipboard">&#128203; Copy Modified</button>
          ${st.statusNotice ? `<span class="hsm-status-toast">${escHtml(st.statusNotice)}</span>` : ''}
        </div>
        <div class="hsm-foot-right">
          <span class="hsm-foot-hint">Header textbox is only updated when you click Apply</span>
          <button type="button" class="hsm-btn" data-hsm-act="cancel">Cancel</button>
          <button type="button" class="hsm-btn hsm-btn-primary" data-hsm-act="apply">&#10003; Apply to Header</button>
        </div>
      </div>
    `;

    bindModalEvents(modal);

    const newMain = modal.querySelector('.hsm-main-scroll');
    if (newMain && prevMainScroll > 0) newMain.scrollTop = prevMainScroll;
    const newLeft = modal.querySelector('.hsm-orig-scroll');
    if (newLeft && prevLeftScroll > 0) newLeft.scrollTop = prevLeftScroll;
    const newRight = modal.querySelector('.hsm-mod-scroll');
    if (newRight && prevRightScroll > 0) newRight.scrollTop = prevRightScroll;
  }

  // ---- WORKSPACE A: ALWAYS-READY SIDE-BY-SIDE VIEW (Original | Modified) ----
  function renderSideBySideWorkspace(st, res) {
    if (st.originalBlocks.length === 0) {
      return `<div class="hsm-main-scroll"><div class="hsm-empty-state">
        <p><strong>No headers loaded yet.</strong></p>
        <p class="hsm-muted">Click <strong>Source</strong> in the top-right to paste raw headers, or paste headers into the Send Page Header textbox first.</p>
      </div></div>`;
    }

    const tagBar =
      res.stats.tagsUsed.length > 0
        ? `<div class="hsm-tags-bar">
            <span class="hsm-tags-bar-lbl">Dynamic Tags in Output:</span>
            ${res.stats.tagsUsed.map((t) => `<code class="hsm-tag-chip">${escHtml(t)}</code>`).join('')}
          </div>`
        : '';

    const directBanner = res.isDirectEdited
      ? `<div class="hsm-direct-badge-bar">
          <span><strong>Manual text edit active</strong> — your custom edits in Modified Headers will be applied directly.</span>
          <button type="button" class="hsm-mini-btn" data-hsm-act="clear-direct-edit">Discard Manual Text Edit</button>
        </div>`
      : '';

    let panesHtml = '';
    if (st.sideViewStyle === 'diff' && !res.isDirectEdited) {
      panesHtml = `
        <div class="hsm-diff-wrap hsm-main-scroll">
          <div class="hsm-diff-head">
            <div>Original Headers (${res.stats.originalCount})</div>
            <div>Modified Headers (${res.stats.keptCount})</div>
          </div>
          <div class="hsm-diff-rows">
            ${res.rows
              .map((row) => {
                const b = row.block;
                if (row.status === 'removed') {
                  return `<div class="hsm-diff-row is-removed">
                    <div class="hsm-diff-cell hsm-diff-left">
                      <span class="hsm-diff-badge hsm-badge-rm">Removed</span>
                      <pre class="hsm-diff-code">${escHtml(row.originalRaw)}</pre>
                    </div>
                    <div class="hsm-diff-cell hsm-diff-right is-empty-slot">
                      <span class="hsm-removed-slot-msg">&mdash; Removed (${escHtml(row.classification.category)}) &mdash;</span>
                      <button type="button" class="hsm-mini-btn hsm-mini-restore" data-hsm-keep="${escHtml(b.id)}">&#8617; Keep</button>
                    </div>
                  </div>`;
                }
                if (row.status === 'modified') {
                  return `<div class="hsm-diff-row is-modified">
                    <div class="hsm-diff-cell hsm-diff-left">
                      <span class="hsm-diff-badge hsm-badge-mod">Modified</span>
                      <pre class="hsm-diff-code">${renderOriginalWithHighlights(b, row.appliedEdits)}</pre>
                    </div>
                    <div class="hsm-diff-cell hsm-diff-right">
                      <span class="hsm-diff-badge hsm-badge-new">${row.appliedEdits.length} tag${row.appliedEdits.length === 1 ? '' : 's'}</span>
                      <pre class="hsm-diff-code">${renderModifiedWithHighlights(b, row.appliedEdits)}</pre>
                    </div>
                  </div>`;
                }
                return `<div class="hsm-diff-row is-unchanged">
                  <div class="hsm-diff-cell hsm-diff-left">
                    <span class="hsm-diff-badge hsm-badge-same">Kept</span>
                    <pre class="hsm-diff-code">${escHtml(row.originalRaw)}</pre>
                  </div>
                  <div class="hsm-diff-cell hsm-diff-right">
                    <span class="hsm-diff-badge hsm-badge-same">Unchanged</span>
                    <pre class="hsm-diff-code">${highlightAppTagsHtml(row.modifiedRaw)}</pre>
                  </div>
                </div>`;
              })
              .join('')}
          </div>
        </div>
      `;
    } else if (st.sideViewStyle === 'edit') {
      panesHtml = `
        <div class="hsm-raw-sbs hsm-sbs-fill">
          <div class="hsm-sbs-pane">
            <div class="hsm-sbs-hd">Original Headers <span>(${res.stats.originalCount})</span></div>
            <pre class="hsm-sbs-pre hsm-orig-scroll">${escHtml(st.workingHeaderSource)}</pre>
          </div>
          <div class="hsm-sbs-pane is-edit-pane">
            <div class="hsm-sbs-hd">
              <span>Modified Headers <span>(${res.stats.keptCount})</span></span>
              <span class="hsm-edit-pill">Direct Edit Mode</span>
            </div>
            <textarea id="hsm-mod-direct-ta" class="hsm-sbs-ta hsm-mod-scroll" spellcheck="false">${escHtml(res.outputText)}</textarea>
          </div>
        </div>
      `;
    } else {
      panesHtml = `
        <div class="hsm-raw-sbs hsm-sbs-fill">
          <div class="hsm-sbs-pane">
            <div class="hsm-sbs-hd">Original Headers <span>(${res.stats.originalCount})</span></div>
            <pre class="hsm-sbs-pre hsm-orig-scroll">${escHtml(st.workingHeaderSource)}</pre>
          </div>
          <div class="hsm-sbs-pane">
            <div class="hsm-sbs-hd">Modified Headers <span>(${res.stats.keptCount})</span></div>
            <pre class="hsm-sbs-pre hsm-mod-scroll">${highlightAppTagsHtml(res.outputText)}</pre>
          </div>
        </div>
      `;
    }

    return `
      <div class="hsm-sbs-shell">
        <div class="hsm-sec-toolbar">
          <div class="hsm-filter-pills">
            <button type="button" class="hsm-fpill ${st.sideViewStyle === 'raw' ? 'is-active' : ''}" data-hsm-sideview="raw">Raw Side-by-Side</button>
            <button type="button" class="hsm-fpill ${st.sideViewStyle === 'diff' ? 'is-active' : ''}" data-hsm-sideview="diff">Aligned Diff</button>
            <button type="button" class="hsm-fpill ${st.sideViewStyle === 'edit' ? 'is-active' : ''}" data-hsm-sideview="edit">&#9998; Edit Modified</button>
          </div>
          <div class="hsm-legend">
            <span class="hsm-leg-item"><i class="hsm-dot hsm-dot-rm"></i>Removed (${res.stats.removedCount})</span>
            <span class="hsm-leg-item"><i class="hsm-dot hsm-dot-mod"></i>Modified (${res.stats.modifiedCount})</span>
            <span class="hsm-leg-item"><i class="hsm-dot hsm-dot-same"></i>Unchanged (${Math.max(0, res.stats.keptCount - res.stats.modifiedCount)})</span>
          </div>
        </div>
        ${tagBar}
        ${directBanner}
        ${panesHtml}
      </div>
    `;
  }

  // ---- WORKSPACE B: MANUAL ISP HEADER PICKER (Choose which ISP headers to Keep / Remove) ----
  function renderIspPickerWorkspace(st, res) {
    if (st.originalBlocks.length === 0) {
      return `<div class="hsm-main-scroll"><div class="hsm-empty-state"><p>No headers loaded.</p></div></div>`;
    }

    const q = (st.clsSearch || '').trim().toLowerCase();
    const matchesQuery = (row) => {
      if (!q) return true;
      return (
        row.block.lower.includes(q) ||
        row.classification.category.toLowerCase().includes(q) ||
        row.block.unfoldedValue.toLowerCase().includes(q)
      );
    };

    const ispRows = res.rows.filter((r) => r.classification.action === 'remove' && matchesQuery(r));
    const senderRows = res.rows.filter((r) => r.classification.action !== 'remove' && matchesQuery(r));
    const removedRows = res.rows.filter((r) => r.status === 'removed' && matchesQuery(r));
    const keptRows = res.rows.filter((r) => r.status !== 'removed' && matchesQuery(r));

    const renderPickerRow = (row) => {
      const b = row.block;
      const isRemoved = row.status === 'removed';
      const isExpanded = !!st.expandedBlocks[b.id];
      const previewVal = isExpanded
        ? b.rawValue
        : b.unfoldedValue.length > 130
        ? b.unfoldedValue.slice(0, 130) + '…'
        : b.unfoldedValue;
      const canExpand = b.isFolded || b.unfoldedValue.length > 130;

      return `<div class="hsm-cls-item ${isRemoved ? 'is-removed' : 'is-kept'}">
        <div class="hsm-cls-item-top">
          <label class="hsm-cls-chk-wrap">
            <input type="checkbox" data-hsm-hdr-keepchk="${escHtml(b.id)}" ${!isRemoved ? 'checked' : ''} title="${isRemoved ? 'Check to KEEP this header' : 'Uncheck to REMOVE this header'}" />
            <code class="hsm-cls-name">${escHtml(b.name || '(malformed line)')}</code>
            <span class="hsm-cat-badge ${categoryBadgeClass(row.classification.category)}">${escHtml(row.classification.category)}</span>
            ${b.isFolded ? `<span class="hsm-fold-badge">${b.lineCount}L</span>` : ''}
            ${row.classification.protectedTechnical ? `<span class="hsm-tech-badge">MIME</span>` : ''}
          </label>
          <div class="hsm-cls-actions">
            ${
              canExpand
                ? `<button type="button" class="hsm-mini-btn" data-hsm-expand="${escHtml(b.id)}">${isExpanded ? 'Hide' : 'Inspect'}</button>`
                : ''
            }
            ${
              isRemoved
                ? `<button type="button" class="hsm-mini-btn hsm-mini-restore" data-hsm-keep="${escHtml(b.id)}">Keep</button>`
                : `<button type="button" class="hsm-mini-btn hsm-mini-remove" data-hsm-remove="${escHtml(b.id)}">Remove</button>`
            }
          </div>
        </div>
        <div class="hsm-cls-reason">${escHtml(row.classification.reason)}</div>
        <pre class="hsm-cls-val ${isExpanded ? 'is-expanded' : ''}">${escHtml(previewVal)}</pre>
      </div>`;
    };

    const showSplitCols = st.clsFilter === 'all';
    const singleList =
      st.clsFilter === 'isp'
        ? ispRows
        : st.clsFilter === 'removed'
        ? removedRows
        : keptRows;

    return `
      <div class="hsm-panel-shell">
        <div class="hsm-panel-banner">
          <div>
            <strong>Choose ISP &amp; Sender Headers</strong>
            <span class="hsm-muted">Checked = <b>Keep</b> · Unchecked = <b>Remove</b>. Choose exact ISP/client headers to strip or keep.</span>
          </div>
          <button type="button" class="hsm-mini-btn hsm-mini-primary" data-hsm-ctrl="back-sbs">&larr; Back to Side-by-Side</button>
        </div>

        <div class="hsm-sec-toolbar">
          <div class="hsm-filter-pills">
            <button type="button" class="hsm-fpill ${st.clsFilter === 'all' ? 'is-active' : ''}" data-hsm-clsfilter="all">All (${res.rows.length})</button>
            <button type="button" class="hsm-fpill ${st.clsFilter === 'isp' ? 'is-active' : ''}" data-hsm-clsfilter="isp">ISP / Client (${ispRows.length})</button>
            <button type="button" class="hsm-fpill ${st.clsFilter === 'removed' ? 'is-active' : ''}" data-hsm-clsfilter="removed">Removed (${removedRows.length})</button>
            <button type="button" class="hsm-fpill ${st.clsFilter === 'kept' ? 'is-active' : ''}" data-hsm-clsfilter="kept">Kept (${keptRows.length})</button>
          </div>
          <div class="hsm-sec-actions">
            <input type="search" id="hsm-cls-search" class="hsm-search-inp" value="${escHtml(st.clsSearch)}" placeholder="Filter headers..." />
            <button type="button" class="hsm-mini-btn hsm-mini-remove" data-hsm-act="remove-all-isp">Remove All ISP</button>
            <button type="button" class="hsm-mini-btn hsm-mini-restore" data-hsm-act="restore-all">Keep All</button>
          </div>
        </div>

        <div class="hsm-main-scroll">
          ${
            showSplitCols
              ? `<div class="hsm-cls-grid">
                  <div class="hsm-cls-col">
                    <div class="hsm-col-head hsm-col-head-rm">
                      <span>ISP, Server &amp; Client Headers <strong>(${ispRows.length})</strong></span>
                      <span class="hsm-muted">Includes Thunderbird, Routing, Auth, Anti-Spam &amp; ISP Diagnostics</span>
                    </div>
                    <div class="hsm-cls-list">
                      ${ispRows.length > 0 ? ispRows.map(renderPickerRow).join('') : `<div class="hsm-empty-mini">No ISP headers detected.</div>`}
                    </div>
                  </div>
                  <div class="hsm-cls-col">
                    <div class="hsm-col-head hsm-col-head-keep">
                      <span>Sender, MIME &amp; Custom Headers <strong>(${senderRows.length})</strong></span>
                      <span class="hsm-muted">Legitimate sender headers kept by default (uncheck any to remove)</span>
                    </div>
                    <div class="hsm-cls-list">
                      ${senderRows.length > 0 ? senderRows.map(renderPickerRow).join('') : `<div class="hsm-empty-mini">No sender headers matched.</div>`}
                    </div>
                  </div>
                </div>`
              : `<div class="hsm-cls-col">
                  <div class="hsm-cls-list">
                    ${singleList.length > 0 ? singleList.map(renderPickerRow).join('') : `<div class="hsm-empty-mini">No headers match this filter.</div>`}
                  </div>
                </div>`
          }
        </div>
      </div>
    `;
  }

  // ---- WORKSPACE C: DYNAMIC TAG REPLACEMENT (Replace All / Manual Select / Custom Rules) ----
  function renderReplacementWorkspace(st, res) {
    // Ensure a valid replacement tab is shown when inside replacement workspace
    const activeTabMode = st.replaceMode === 'none' ? 'replace_all' : st.replaceMode;
    const savedMode = st.replaceMode;
    if (st.replaceMode === 'none') st.replaceMode = activeTabMode;
    const bodyHtml = renderReplacementSection(st, res);
    st.replaceMode = savedMode;

    return `
      <div class="hsm-panel-shell">
        <div class="hsm-panel-banner">
          <div>
            <strong>Replace Header Values with App Dynamic Tags</strong>
            <span class="hsm-muted">Uses only verified Main App tags from <code>production_test.py</code> &amp; Tags Help.</span>
          </div>
          <button type="button" class="hsm-mini-btn hsm-mini-primary" data-hsm-ctrl="back-sbs">&larr; Back to Side-by-Side</button>
        </div>
        <div class="hsm-main-scroll">
          ${bodyHtml}
        </div>
      </div>
    `;
  }

  // ---- WORKSPACE D: EMAIL AUTHENTICATION INSPECTOR (SPF / DKIM / DMARC / ARC / Spam) ----
  function renderAuthInspectorWorkspace(st) {
    const auth = st.authReport || parseEmailAuthentication(st.originalBlocks);
    const spfM = authStatusMeta(auth.spf.status);
    const dkimM = authStatusMeta(auth.dkim.status);
    const dmarcM = authStatusMeta(auth.dmarc.status);

    const renderDetailRow = (label, val) =>
      val ? `<div class="hsm-auth-kv"><span>${escHtml(label)}</span><code>${escHtml(val)}</code></div>` : '';

    return `
      <div class="hsm-panel-shell">
        <div class="hsm-panel-banner">
          <div>
            <strong>Email Authentication Inspector (SPF · DKIM · DMARC)</strong>
            <span class="hsm-muted">${auth.primaryServer ? `Primary receiver verdict from <b>${escHtml(auth.primaryServer)}</b>` : 'Parsed from original email headers (always preserved even after removing ISP headers)'}</span>
          </div>
          <button type="button" class="hsm-mini-btn hsm-mini-primary" data-hsm-ctrl="back-sbs">&larr; Back to Side-by-Side</button>
        </div>

        <div class="hsm-main-scroll">
          ${
            !auth.hasAuthHeaders
              ? `<div class="hsm-empty-state">
                  <p><strong>No SPF, DKIM, DMARC, or Authentication-Results headers found.</strong></p>
                  <p class="hsm-muted">Paste the full raw source of a received email (including <code>Authentication-Results</code>, <code>Received-SPF</code>, <code>DKIM-Signature</code>, or <code>ARC-Authentication-Results</code>) to inspect authentication pass/fail verdicts.</p>
                </div>`
              : `
                <!-- Primary SPF / DKIM / DMARC Cards -->
                <div class="hsm-auth-grid">
                  <div class="hsm-auth-card ${spfM.cls}">
                    <div class="hsm-auth-card-top">
                      <span class="hsm-auth-proto">SPF</span>
                      <span class="hsm-auth-badge ${spfM.cls}">${escHtml(spfM.label)}</span>
                    </div>
                    <div class="hsm-auth-meta">
                      ${renderDetailRow('Mail-From', auth.spf.mailFrom)}
                      ${renderDetailRow('Sending IP', auth.spf.clientIp)}
                      ${renderDetailRow('HELO', auth.spf.helo)}
                      ${renderDetailRow('Source', auth.spf.source)}
                      ${auth.spf.note ? `<div class="hsm-auth-note">${escHtml(auth.spf.note)}</div>` : ''}
                    </div>
                  </div>

                  <div class="hsm-auth-card ${dkimM.cls}">
                    <div class="hsm-auth-card-top">
                      <span class="hsm-auth-proto">DKIM</span>
                      <span class="hsm-auth-badge ${dkimM.cls}">${escHtml(dkimM.label)}</span>
                    </div>
                    <div class="hsm-auth-meta">
                      ${renderDetailRow('Signing Domain', auth.dkim.domain || auth.dkim.identity)}
                      ${renderDetailRow('Selector (s=)', auth.dkim.selector)}
                      ${renderDetailRow('Identity (i=)', auth.dkim.identity)}
                      ${renderDetailRow('Source', auth.dkim.source)}
                      ${auth.dkim.results && auth.dkim.results.length > 1 ? `<div class="hsm-auth-note">${auth.dkim.results.length} DKIM results verified on primary hop</div>` : ''}
                      ${auth.dkim.note ? `<div class="hsm-auth-note">${escHtml(auth.dkim.note)}</div>` : ''}
                    </div>
                  </div>

                  <div class="hsm-auth-card ${dmarcM.cls}">
                    <div class="hsm-auth-card-top">
                      <span class="hsm-auth-proto">DMARC</span>
                      <span class="hsm-auth-badge ${dmarcM.cls}">${escHtml(dmarcM.label)}</span>
                    </div>
                    <div class="hsm-auth-meta">
                      ${renderDetailRow('Header From', auth.dmarc.headerFrom || auth.headerFromDomain)}
                      ${renderDetailRow('Policy (p=)', auth.dmarc.policy)}
                      ${renderDetailRow('Action / Dis', auth.dmarc.action || auth.dmarc.disposition)}
                      ${renderDetailRow('Source', auth.dmarc.source)}
                      ${auth.dmarc.note ? `<div class="hsm-auth-note">${escHtml(auth.dmarc.note)}</div>` : ''}
                    </div>
                  </div>
                </div>

                <!-- Extra Deliverability Signals (ARC, IPRev, CompAuth, SCL/BCL, Spam) -->
                ${
                  auth.iprev || auth.compauth || auth.arc.sealCount > 0 || auth.spamSignals.length > 0
                    ? `<div class="hsm-auth-extras">
                        ${
                          auth.iprev
                            ? `<div class="hsm-auth-extra-pill ${authStatusMeta(auth.iprev.status).cls}">
                                <span>IPRev / rDNS</span>
                                <strong>${escHtml(authStatusMeta(auth.iprev.status).label)}</strong>
                                ${auth.iprev.ip ? `<code>${escHtml(auth.iprev.ip)}</code>` : ''}
                              </div>`
                            : ''
                        }
                        ${
                          auth.compauth
                            ? `<div class="hsm-auth-extra-pill ${authStatusMeta(auth.compauth.status).cls}">
                                <span>CompAuth</span>
                                <strong>${escHtml(authStatusMeta(auth.compauth.status).label)}</strong>
                                ${auth.compauth.reason ? `<code>reason=${escHtml(auth.compauth.reason)}</code>` : ''}
                              </div>`
                            : ''
                        }
                        ${
                          auth.arc.sealCount > 0
                            ? `<div class="hsm-auth-extra-pill ${authStatusMeta(auth.arc.status).cls}">
                                <span>ARC Chain</span>
                                <strong>${auth.arc.sealCount} seal${auth.arc.sealCount === 1 ? '' : 's'} (${escHtml(auth.arc.status.toUpperCase())})</strong>
                              </div>`
                            : ''
                        }
                        ${auth.spamSignals
                          .map(
                            (sig) => `<div class="hsm-auth-extra-pill hsm-auth-none">
                              <span>${escHtml(sig.label)}</span>
                              <code>${escHtml(sig.value)}</code>
                            </div>`
                          )
                          .join('')}
                      </div>`
                    : ''
                }

                <!-- Per-Hop Authentication Results Breakdown -->
                ${
                  auth.hops.length > 0
                    ? `<div class="hsm-auth-section">
                        <div class="hsm-auth-sec-hd">Authentication Hops &amp; Verdicts (${auth.hops.length})</div>
                        <div class="hsm-auth-hops">
                          ${auth.hops
                            .map((h) => {
                              const pills = [];
                              if (h.spf) pills.push(`<span class="hsm-auth-badge ${authStatusMeta(h.spf.status).cls}">SPF: ${escHtml(authStatusMeta(h.spf.status).label)}</span>`);
                              for (const dk of h.dkimList) {
                                pills.push(`<span class="hsm-auth-badge ${authStatusMeta(dk.status).cls}">DKIM: ${escHtml(authStatusMeta(dk.status).label)}${dk.domain ? ' (' + escHtml(dk.domain) + ')' : ''}</span>`);
                              }
                              if (h.dmarc) pills.push(`<span class="hsm-auth-badge ${authStatusMeta(h.dmarc.status).cls}">DMARC: ${escHtml(authStatusMeta(h.dmarc.status).label)}${h.dmarc.action ? ' · action=' + escHtml(h.dmarc.action) : ''}</span>`);
                              if (h.iprev) pills.push(`<span class="hsm-auth-badge ${authStatusMeta(h.iprev.status).cls}">IPRev: ${escHtml(authStatusMeta(h.iprev.status).label)}</span>`);
                              if (h.compauth) pills.push(`<span class="hsm-auth-badge ${authStatusMeta(h.compauth.status).cls}">CompAuth: ${escHtml(authStatusMeta(h.compauth.status).label)}</span>`);

                              return `<div class="hsm-auth-hop-card">
                                <div class="hsm-auth-hop-hd">
                                  <div class="hsm-cls-name-wrap">
                                    <code class="hsm-cls-name">${escHtml(h.headerName)}</code>
                                    ${h.arcInstance ? `<span class="hsm-fold-badge">${escHtml(h.arcInstance)}</span>` : ''}
                                    ${h.server ? `<span class="hsm-cat-badge hsm-cat-esp">${escHtml(h.server)}</span>` : ''}
                                  </div>
                                  <div class="hsm-auth-hop-pills">${pills.join('')}</div>
                                </div>
                                <pre class="hsm-cls-val is-expanded">${escHtml(h.raw)}</pre>
                              </div>`;
                            })
                            .join('')}
                        </div>
                      </div>`
                    : ''
                }

                <!-- DKIM Signatures Present -->
                ${
                  auth.dkimSignatures.length > 0
                    ? `<div class="hsm-auth-section">
                        <div class="hsm-auth-sec-hd">DKIM Signatures Present (${auth.dkimSignatures.length})</div>
                        <div class="hsm-auth-hops">
                          ${auth.dkimSignatures
                            .map(
                              (sig) => `<div class="hsm-auth-hop-card">
                                <div class="hsm-auth-hop-hd">
                                  <div class="hsm-cls-name-wrap">
                                    <code class="hsm-cls-name">DKIM-Signature</code>
                                    ${sig.domain ? `<span class="hsm-cat-badge hsm-cat-core">d=${escHtml(sig.domain)}</span>` : ''}
                                    ${sig.selector ? `<span class="hsm-fold-badge">s=${escHtml(sig.selector)}</span>` : ''}
                                    ${sig.algo ? `<span class="hsm-fold-badge">${escHtml(sig.algo)}</span>` : ''}
                                  </div>
                                </div>
                              </div>`
                            )
                            .join('')}
                        </div>
                      </div>`
                    : ''
                }
              `
          }
        </div>
      </div>
    `;
  }

  // ---- SECTION 2 INNER RENDERER: DYNAMIC REPLACEMENT ----
  function renderReplacementSection(st, res) {
    const keptIds = new Set(res.rows.filter((r) => r.status !== 'removed').map((r) => r.block.id));
    const keptBlocks = st.originalBlocks.filter((b) => keptIds.has(b.id));
    const keptCands = st.candidates.filter((c) => keptIds.has(c.blockId));
    const autoEligibleCands = keptCands.filter((c) => c.autoEligible);
    const protectedBlocks = keptBlocks.filter((b) => st.classifications[b.id]?.protectedTechnical);

    let modeBodyHtml = '';

    // Mode 1: REPLACE ALL
    if (st.replaceMode === 'replace_all') {
      modeBodyHtml = `
        <div class="hsm-mode-desc">
          <strong>Replace All Mode:</strong> Automatically replaces all high-confidence sender-specific values across preserved headers using verified Main App tags. Fixed technical MIME values (<code>MIME-Version</code>, multipart <code>Content-Type</code> / <code>boundary</code>, <code>Content-Transfer-Encoding</code>) remain safely unchanged.
        </div>
        ${
          autoEligibleCands.length === 0
            ? `<div class="hsm-empty-state"><p>No hardcoded sender values found to auto-replace in the preserved headers (or they already use dynamic tags).</p></div>`
            : `<div class="hsm-cand-table">
                ${autoEligibleCands
                  .map((c) => {
                    const enabled = st.replaceAllOverrides[c.id] !== false;
                    const chosenTag = st.manualTagOverrides[c.id] || c.suggestedTag;
                    return `<div class="hsm-cand-row ${enabled ? 'is-checked' : 'is-muted'}">
                      <label class="hsm-cand-check">
                        <input type="checkbox" data-hsm-ra-toggle="${escHtml(c.id)}" ${enabled ? 'checked' : ''} />
                        <span class="hsm-cand-hdr">${escHtml(c.headerName)}</span>
                        <span class="hsm-cand-lbl">${escHtml(c.fieldLabel)}</span>
                      </label>
                      <div class="hsm-cand-orig" title="${escHtml(c.originalText)}"><code>${escHtml(c.originalText)}</code></div>
                      <div class="hsm-cand-arrow">&rarr;</div>
                      <div class="hsm-cand-picker">
                        <select class="hsm-tag-select" data-hsm-tag-sel="${escHtml(c.id)}" ${enabled ? '' : 'disabled'}>
                          ${buildTagSelectOptionsHtml(chosenTag, c.alternatives)}
                        </select>
                      </div>
                    </div>`;
                  })
                  .join('')}
              </div>`
        }
        ${
          protectedBlocks.length > 0
            ? `<div class="hsm-tech-note">
                <strong>Protected technical headers kept unchanged:</strong>
                ${protectedBlocks.map((b) => `<code>${escHtml(b.name)}</code>`).join(' ')}
              </div>`
            : ''
        }
      `;
    }

    // Mode 2: MANUAL SELECTION
    else if (st.replaceMode === 'manual') {
      const candsByBlk = {};
      for (const c of keptCands) {
        if (!candsByBlk[c.blockId]) candsByBlk[c.blockId] = [];
        candsByBlk[c.blockId].push(c);
      }
      const selectedCount = keptCands.filter((c) => st.manualSelections[c.id] === true).length;

      modeBodyHtml = `
        <div class="hsm-mode-desc hsm-mode-desc-row">
          <div>
            <strong>Manual Selection Mode:</strong> Select only the specific header values you want to replace with existing app tags. Unchecked headers remain 100% untouched.
          </div>
          <div class="hsm-quick-sel">
            <button type="button" class="hsm-mini-btn" data-hsm-msel="none">Select None</button>
            <button type="button" class="hsm-mini-btn" data-hsm-msel="to-only">To Only ([email])</button>
            <button type="button" class="hsm-mini-btn" data-hsm-msel="eligible">Select All Eligible (${autoEligibleCands.length})</button>
            <span class="hsm-sel-badge">${selectedCount} selected</span>
          </div>
        </div>
        <div class="hsm-manual-list">
          ${keptBlocks
            .map((b) => {
              const blkCands = candsByBlk[b.id] || [];
              const cls = st.classifications[b.id];
              return `<div class="hsm-manual-card ${blkCands.some((c) => st.manualSelections[c.id]) ? 'has-active' : ''}">
                <div class="hsm-manual-card-hd">
                  <div class="hsm-cls-name-wrap">
                    <code class="hsm-cls-name">${escHtml(b.name)}</code>
                    <span class="hsm-cat-badge ${categoryBadgeClass(cls?.category)}">${escHtml(cls?.category || 'Header')}</span>
                  </div>
                  <code class="hsm-manual-raw-snip">${escHtml(b.unfoldedValue.length > 96 ? b.unfoldedValue.slice(0, 96) + '…' : b.unfoldedValue)}</code>
                </div>
                ${
                  blkCands.length === 0
                    ? `<div class="hsm-manual-none">No automatic dynamic mapping needed — value preserved unchanged${containsAppTag(b.rawValue) ? ' (already contains dynamic tag)' : ''}.</div>`
                    : `<div class="hsm-manual-cands">
                        ${blkCands
                          .map((c) => {
                            const checked = st.manualSelections[c.id] === true;
                            const chosenTag = st.manualTagOverrides[c.id] || c.suggestedTag;
                            return `<div class="hsm-cand-row ${checked ? 'is-checked' : ''}">
                              <label class="hsm-cand-check">
                                <input type="checkbox" data-hsm-ms-toggle="${escHtml(c.id)}" ${checked ? 'checked' : ''} />
                                <span class="hsm-cand-lbl">${escHtml(c.fieldLabel)}</span>
                                ${!c.autoEligible ? `<span class="hsm-opt-pill">Opt-in</span>` : ''}
                              </label>
                              <div class="hsm-cand-orig" title="${escHtml(c.originalText)}"><code>${escHtml(c.originalText)}</code></div>
                              <div class="hsm-cand-arrow">&rarr;</div>
                              <div class="hsm-cand-picker">
                                <select class="hsm-tag-select" data-hsm-tag-sel="${escHtml(c.id)}">
                                  ${buildTagSelectOptionsHtml(chosenTag, c.alternatives)}
                                </select>
                              </div>
                            </div>`;
                          })
                          .join('')}
                      </div>`
                }
              </div>`;
            })
            .join('')}
        </div>
      `;
    }

    // Mode 3: CUSTOM REPLACEMENT RULES
    else {
      const editingRule = st.editingRuleId
        ? st.customRules.find((r) => r.id === st.editingRuleId)
        : null;
      const keptHeaderNames = Array.from(new Set(keptBlocks.map((b) => b.name).filter(Boolean)));
      const formHeaderVal = editingRule ? editingRule.headerPattern : '*';
      const formMatchType = editingRule ? editingRule.matchType : 'contains';
      const formMatchVal = editingRule ? editingRule.matchValue : '';
      const formReplTag = editingRule ? editingRule.replacementTag : '[domain]';
      const formName = editingRule ? editingRule.name || '' : '';

      modeBodyHtml = `
        <div class="hsm-mode-desc">
          <strong>Custom Replacement Rules:</strong> Match specific headers or values (contains, exact, regex, email, or sender domain) and replace them with any supported Main App tag. Apply rules individually or combine them with Replace All / Manual Selection.
        </div>

        <div class="hsm-rule-builder">
          <div class="hsm-rule-builder-hd">
            <strong>${editingRule ? 'Edit Custom Rule' : 'Add Custom Replacement Rule'}</strong>
            ${editingRule ? `<button type="button" class="hsm-mini-btn" data-hsm-act="cancel-edit-rule">Cancel Edit</button>` : ''}
          </div>
          <div class="hsm-rule-grid">
            <label class="hsm-fld">
              <span>Target Header</span>
              <input type="text" id="hsm-rf-header" list="hsm-hdr-datalist" value="${escHtml(formHeaderVal)}" placeholder="* (any preserved header) or From / X-Custom" />
              <datalist id="hsm-hdr-datalist">
                <option value="*">* (Any preserved non-MIME header)</option>
                ${keptHeaderNames.map((n) => `<option value="${escHtml(n)}"></option>`).join('')}
              </datalist>
            </label>
            <label class="hsm-fld">
              <span>Match Type</span>
              <select id="hsm-rf-type">
                <option value="contains" ${formMatchType === 'contains' ? 'selected' : ''}>Contains text</option>
                <option value="exact" ${formMatchType === 'exact' ? 'selected' : ''}>Exact header value</option>
                <option value="domain" ${formMatchType === 'domain' ? 'selected' : ''}>Domain match</option>
                <option value="email" ${formMatchType === 'email' ? 'selected' : ''}>Email address</option>
                <option value="regex" ${formMatchType === 'regex' ? 'selected' : ''}>Regular expression (Regex)</option>
              </select>
            </label>
            <label class="hsm-fld">
              <span>Match Value</span>
              <input type="text" id="hsm-rf-match" value="${escHtml(formMatchVal)}" placeholder="${formMatchType === 'email' ? 'Optional filter (leave blank for any email)' : 'e.g. oldcompany.com or Support Team'}" />
            </label>
            <label class="hsm-fld">
              <span>Replacement App Tag</span>
              <select id="hsm-rf-tag-sel">
                ${buildTagSelectOptionsHtml(formReplTag, [])}
              </select>
            </label>
            <label class="hsm-fld">
              <span>Or Custom Pattern (Real Tags Only)</span>
              <input type="text" id="hsm-rf-tag-custom" value="${escHtml(formReplTag)}" placeholder="e.g. [a_7]@[domain] or [email]" />
            </label>
            <label class="hsm-fld">
              <span>Rule Label (Optional)</span>
              <input type="text" id="hsm-rf-name" value="${escHtml(formName)}" placeholder="e.g. Replace brand domain" />
            </label>
          </div>
          ${st.ruleFormError ? `<div class="hsm-rule-err">${escHtml(st.ruleFormError)}</div>` : ''}
          <div class="hsm-rule-builder-ft">
            <span class="hsm-muted">Rules are saved in browser storage and strictly validated against existing app tags.</span>
            <button type="button" class="hsm-mini-btn hsm-mini-primary" data-hsm-act="save-rule">${editingRule ? 'Update Rule' : '+ Add Rule'}</button>
          </div>
        </div>

        <div class="hsm-rules-list">
          ${
            st.customRules.length === 0
              ? `<div class="hsm-empty-mini">No custom rules created yet. Add one above to replace custom sender values with existing app tags.</div>`
              : st.customRules
                  .map((r) => {
                    const hits = res.ruleHitCounts[r.id] || 0;
                    const err = res.ruleErrors[r.id];
                    const isSolo = st.customRuleSoloId === r.id;
                    return `<div class="hsm-rule-item ${r.enabled === false ? 'is-disabled' : ''} ${isSolo ? 'is-solo' : ''}">
                      <label class="hsm-rule-toggle">
                        <input type="checkbox" data-hsm-rule-toggle="${escHtml(r.id)}" ${r.enabled !== false ? 'checked' : ''} />
                      </label>
                      <div class="hsm-rule-meta">
                        <div class="hsm-rule-top">
                          <strong>${escHtml(r.name || `${r.headerPattern || '*'} (${r.matchType})`)}</strong>
                          <span class="hsm-rule-chip">Header: <code>${escHtml(r.headerPattern || '*')}</code></span>
                          <span class="hsm-rule-chip">${escHtml(r.matchType)}: <code>${escHtml(r.matchValue || '(any)')}</code></span>
                          <span class="hsm-cand-arrow">&rarr;</span>
                          <mark class="hsm-tag-hl">${escHtml(r.replacementTag)}</mark>
                          <span class="hsm-hit-pill ${hits > 0 ? 'has-hits' : ''}">${hits} match${hits === 1 ? '' : 'es'}</span>
                        </div>
                        ${err ? `<div class="hsm-rule-err">${escHtml(err)}</div>` : ''}
                      </div>
                      <div class="hsm-rule-acts">
                        <button type="button" class="hsm-mini-btn ${isSolo ? 'is-active' : ''}" data-hsm-rule-solo="${escHtml(r.id)}" title="Apply ONLY this rule to preview/apply">${isSolo ? 'Solo Active' : 'Apply Alone'}</button>
                        <button type="button" class="hsm-mini-btn" data-hsm-rule-edit="${escHtml(r.id)}">Edit</button>
                        <button type="button" class="hsm-mini-btn hsm-mini-remove" data-hsm-rule-del="${escHtml(r.id)}">Delete</button>
                      </div>
                    </div>`;
                  })
                  .join('')
          }
        </div>
      `;
    }

    return `
      <div class="hsm-sec-toolbar">
        <div class="hsm-mode-tabs">
          <button type="button" class="hsm-mode-tab ${st.replaceMode === 'replace_all' && !st.customRuleSoloId ? 'is-active' : ''}" data-hsm-mode="replace_all">Replace All</button>
          <button type="button" class="hsm-mode-tab ${st.replaceMode === 'manual' && !st.customRuleSoloId ? 'is-active' : ''}" data-hsm-mode="manual">Manual Selection</button>
          <button type="button" class="hsm-mode-tab ${st.replaceMode === 'custom_only' || st.customRuleSoloId ? 'is-active' : ''}" data-hsm-mode="custom_only">Custom Rules (${st.customRules.length})</button>
        </div>
        <div class="hsm-sec-actions">
          ${
            st.replaceMode !== 'custom_only' && st.customRules.length > 0
              ? `<label class="hsm-inline-chk" title="Also apply enabled custom replacement rules alongside this mode">
                  <input type="checkbox" id="hsm-apply-custom-combo" ${st.applyCustomWithMode ? 'checked' : ''} />
                  <span>+ Apply enabled Custom Rules</span>
                </label>`
              : ''
          }
          <button type="button" class="hsm-mini-btn hsm-mini-primary" data-hsm-ctrl="back-sbs">View Side-by-Side &rarr;</button>
        </div>
      </div>
      ${modeBodyHtml}
    `;
  }

  function bindModalEvents(modal) {
    const st = activeState;
    if (!st) return;

    // Right-Side Control Menu Actions
    modal.querySelectorAll('[data-hsm-ctrl]').forEach((el) => {
      el.addEventListener('click', () => {
        const ctrl = el.dataset.hsmCtrl;
        if (ctrl === 'clean-and-tag') {
          st.ispRemovalEnabled = true;
          st.userKeepOverrides = {};
          st.replaceMode = 'replace_all';
          st.customRuleSoloId = null;
          st.manualDirectText = null;
          st.activeWorkspace = 'side_by_side';
          st.statusNotice = 'Removed all ISP headers & applied app tags';
          renderModal();
          return;
        }
        if (ctrl === 'toggle-remove-isp') {
          const allIspOff = st.ispRemovalEnabled && Object.keys(st.userKeepOverrides).length === 0;
          if (allIspOff) {
            st.ispRemovalEnabled = false;
            st.userKeepOverrides = {};
            st.statusNotice = 'All ISP headers restored';
          } else {
            st.ispRemovalEnabled = true;
            st.userKeepOverrides = {};
            st.statusNotice = `Removed all ${countDetectedIsp(st)} ISP / client headers`;
          }
          st.manualDirectText = null;
          renderModal();
          return;
        }
        if (ctrl === 'open-isp-picker') {
          st.activeWorkspace = st.activeWorkspace === 'isp_picker' ? 'side_by_side' : 'isp_picker';
          st.statusNotice = '';
          renderModal();
          return;
        }
        if (ctrl === 'toggle-replace-tags') {
          st.manualDirectText = null;
          if (st.replaceMode === 'replace_all' && !st.customRuleSoloId) {
            st.replaceMode = 'none';
            st.statusNotice = 'App tag replacements cleared';
          } else {
            st.replaceMode = 'replace_all';
            st.customRuleSoloId = null;
            st.statusNotice = 'Replaced eligible header values with app tags';
          }
          renderModal();
          return;
        }
        if (ctrl === 'open-manual-tags') {
          st.manualDirectText = null;
          st.replaceMode = 'manual';
          st.customRuleSoloId = null;
          st.activeWorkspace = 'replacement';
          st.statusNotice = '';
          renderModal();
          return;
        }
        if (ctrl === 'open-custom-rules') {
          st.manualDirectText = null;
          if (st.replaceMode === 'none') st.replaceMode = 'custom_only';
          else st.replaceMode = 'custom_only';
          st.activeWorkspace = 'replacement';
          st.statusNotice = '';
          renderModal();
          return;
        }
        if (ctrl === 'open-auth') {
          st.activeWorkspace = st.activeWorkspace === 'auth' ? 'side_by_side' : 'auth';
          st.statusNotice = '';
          renderModal();
          return;
        }
        if (ctrl === 'back-sbs') {
          st.activeWorkspace = 'side_by_side';
          renderModal();
          return;
        }
      });
    });

    // Side-by-Side View Style Switcher (Raw / Aligned Diff / Direct Edit)
    modal.querySelectorAll('[data-hsm-sideview]').forEach((btn) => {
      btn.addEventListener('click', () => {
        st.sideViewStyle = btn.dataset.hsmSideview;
        renderModal();
      });
    });

    // Direct Edit Textarea on Modified Headers Pane
    const directTa = modal.querySelector('#hsm-mod-direct-ta');
    if (directTa) {
      directTa.addEventListener('input', () => {
        st.manualDirectText = directTa.value;
      });
    }

    // Classification filters & search inside Manual ISP Picker
    modal.querySelectorAll('[data-hsm-clsfilter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        st.clsFilter = btn.dataset.hsmClsfilter;
        renderModal();
      });
    });
    const clsSearchEl = modal.querySelector('#hsm-cls-search');
    if (clsSearchEl) {
      clsSearchEl.addEventListener('input', () => {
        const pos = clsSearchEl.selectionStart;
        st.clsSearch = clsSearchEl.value;
        renderModal();
        const refocused = overlayEl?.querySelector('#hsm-cls-search');
        if (refocused) {
          refocused.focus();
          try { refocused.setSelectionRange(pos, pos); } catch (_) {}
        }
      });
    }

    // Per-Header Keep/Remove Checkbox inside Manual ISP Picker
    modal.querySelectorAll('[data-hsm-hdr-keepchk]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.hsmHdrKeepchk;
        st.manualDirectText = null;
        st.userKeepOverrides[id] = cb.checked ? 'keep' : 'remove';
        st.statusNotice = cb.checked ? 'Header kept' : 'Header marked for removal';
        renderModal();
      });
    });

    // Individual Restore / Remove / Expand
    modal.querySelectorAll('[data-hsm-keep]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.hsmKeep;
        st.manualDirectText = null;
        st.userKeepOverrides[id] = 'keep';
        st.statusNotice = 'Header kept';
        renderModal();
      });
    });
    modal.querySelectorAll('[data-hsm-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.hsmRemove;
        st.manualDirectText = null;
        st.userKeepOverrides[id] = 'remove';
        st.statusNotice = 'Header removed';
        renderModal();
      });
    });
    modal.querySelectorAll('[data-hsm-expand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.hsmExpand;
        st.expandedBlocks[id] = !st.expandedBlocks[id];
        renderModal();
      });
    });

    // Replacement mode switcher
    modal.querySelectorAll('[data-hsm-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        st.manualDirectText = null;
        st.replaceMode = btn.dataset.hsmMode;
        st.customRuleSoloId = null;
        st.statusNotice = '';
        renderModal();
      });
    });

    // Replace All per-candidate checkbox
    modal.querySelectorAll('[data-hsm-ra-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.hsmRaToggle;
        if (cb.checked) delete st.replaceAllOverrides[id];
        else st.replaceAllOverrides[id] = false;
        renderModal();
      });
    });

    // Manual Selection per-candidate checkbox
    modal.querySelectorAll('[data-hsm-ms-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        st.manualSelections[cb.dataset.hsmMsToggle] = cb.checked;
        renderModal();
      });
    });

    // Manual Selection quick buttons
    modal.querySelectorAll('[data-hsm-msel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.hsmMsel;
        for (const c of st.candidates) {
          if (kind === 'none') st.manualSelections[c.id] = false;
          else if (kind === 'eligible') st.manualSelections[c.id] = !!c.autoEligible;
          else if (kind === 'to-only') st.manualSelections[c.id] = c.partType === 'to_email';
        }
        renderModal();
      });
    });

    // Tag picker dropdowns (both Replace All & Manual Selection)
    modal.querySelectorAll('[data-hsm-tag-sel]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const id = sel.dataset.hsmTagSel;
        st.manualTagOverrides[id] = sel.value;
        if (st.replaceMode === 'manual') {
          st.manualSelections[id] = true; // Auto-check when user explicitly picks a tag!
        }
        renderModal();
      });
    });

    // Combine custom rules toggle
    modal.querySelector('#hsm-apply-custom-combo')?.addEventListener('change', (e) => {
      st.applyCustomWithMode = !!e.target.checked;
      renderModal();
    });

    // Custom rule tag dropdown <-> custom input sync
    const rfSel = modal.querySelector('#hsm-rf-tag-sel');
    const rfCustom = modal.querySelector('#hsm-rf-tag-custom');
    if (rfSel && rfCustom) {
      rfSel.addEventListener('change', () => {
        rfCustom.value = rfSel.value;
      });
    }

    // Custom rule list actions
    modal.querySelectorAll('[data-hsm-rule-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const r = st.customRules.find((x) => x.id === cb.dataset.hsmRuleToggle);
        if (r) {
          r.enabled = cb.checked;
          saveCustomRules(st.customRules);
          renderModal();
        }
      });
    });
    modal.querySelectorAll('[data-hsm-rule-solo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.hsmRuleSolo;
        st.customRuleSoloId = st.customRuleSoloId === id ? null : id;
        renderModal();
      });
    });
    modal.querySelectorAll('[data-hsm-rule-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        st.editingRuleId = btn.dataset.hsmRuleEdit;
        st.ruleFormError = '';
        renderModal();
      });
    });
    modal.querySelectorAll('[data-hsm-rule-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.hsmRuleDel;
        st.customRules = st.customRules.filter((r) => r.id !== id);
        if (st.editingRuleId === id) st.editingRuleId = null;
        if (st.customRuleSoloId === id) st.customRuleSoloId = null;
        saveCustomRules(st.customRules);
        renderModal();
      });
    });

    // Preview style toggle
    modal.querySelectorAll('[data-hsm-prevstyle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        st.previewStyle = btn.dataset.hsmPrevstyle;
        renderModal();
      });
    });

    // General action buttons
    modal.querySelectorAll('[data-hsm-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.hsmAct;
        if (act === 'cancel') {
          closeModal(false);
          return;
        }
        if (act === 'apply') {
          const finalRes = getActiveResult(st);
          const onApply = st.opts?.onApply;
          closeModal(true);
          if (typeof onApply === 'function') {
            onApply(finalRes.outputText, {
              keptCount: finalRes.stats.keptCount,
              removedCount: finalRes.stats.removedCount,
              replacedCount: finalRes.stats.replacementCount,
              tagCount: finalRes.stats.tagCount,
              tagsUsed: finalRes.stats.tagsUsed,
              mode: st.replaceMode,
            });
          }
          return;
        }
        if (act === 'reset') {
          // Restore original headers and reset all pending choices inside Header Studio
          const fresh = initStudioState(st.opts);
          fresh.customRules = st.customRules; // Preserve user's saved custom rule library
          fresh.statusNotice = 'Reset to original headers';
          activeState = fresh;
          renderModal();
          return;
        }
        if (act === 'clear-direct-edit') {
          st.manualDirectText = null;
          st.statusNotice = 'Synced Modified Headers back to active rules';
          renderModal();
          return;
        }
        if (act === 'copy-output') {
          const finalRes = getActiveResult(st);
          if (navigator.clipboard) {
            navigator.clipboard.writeText(finalRes.outputText).catch(() => {});
          }
          st.statusNotice = 'Modified headers copied!';
          renderModal();
          return;
        }
        if (act === 'toggle-raw') {
          st.showRawEditor = !st.showRawEditor;
          renderModal();
          return;
        }
        if (act === 'reparse-raw') {
          const ta = modal.querySelector('#hsm-raw-input-ta');
          if (ta) {
            rebuildFromRawText(st, ta.value);
            st.statusNotice = `Re-analyzed ${st.originalBlocks.length} headers`;
            renderModal();
          }
          return;
        }
        if (act === 'dismiss-body-banner') {
          st.bodyDismissed = true;
          renderModal();
          return;
        }
        if (act === 'send-body-out') {
          if (st.attachedBodyInfo && typeof st.opts.onSplitBody === 'function') {
            const ok = st.opts.onSplitBody(st.attachedBodyInfo.body);
            if (ok !== false) {
              st.bodyDismissed = true;
              st.statusNotice = 'Body sent to Email Body textbox';
              renderModal();
            }
          }
          return;
        }
        if (act === 'remove-all-isp' || act === 'auto-classify') {
          st.manualDirectText = null;
          st.ispRemovalEnabled = true;
          st.userKeepOverrides = {};
          st.statusNotice = `Removed all ${countDetectedIsp(st)} ISP / client headers`;
          renderModal();
          return;
        }
        if (act === 'restore-all') {
          st.manualDirectText = null;
          st.ispRemovalEnabled = false;
          st.userKeepOverrides = {};
          st.statusNotice = 'All headers kept';
          renderModal();
          return;
        }
        if (act === 'cancel-edit-rule') {
          st.editingRuleId = null;
          st.ruleFormError = '';
          renderModal();
          return;
        }
        if (act === 'save-rule') {
          const headerPattern = (modal.querySelector('#hsm-rf-header')?.value || '*').trim() || '*';
          const matchType = modal.querySelector('#hsm-rf-type')?.value || 'contains';
          const matchValue = (modal.querySelector('#hsm-rf-match')?.value || '').trim();
          const replacementTag = (modal.querySelector('#hsm-rf-tag-custom')?.value || modal.querySelector('#hsm-rf-tag-sel')?.value || '').trim();
          const name = (modal.querySelector('#hsm-rf-name')?.value || '').trim();

          if ((matchType === 'contains' || matchType === 'exact' || matchType === 'regex') && !matchValue) {
            st.ruleFormError = 'Enter a match value for this rule type.';
            renderModal();
            return;
          }
          if (matchType === 'regex') {
            try {
              new RegExp(matchValue, 'gi');
            } catch (err) {
              st.ruleFormError = `Invalid regular expression: ${err.message}`;
              renderModal();
              return;
            }
          }
          const validTag = validateReplacementTemplate(replacementTag);
          if (!validTag.ok) {
            st.ruleFormError = validTag.error;
            renderModal();
            return;
          }

          if (st.editingRuleId) {
            const idx = st.customRules.findIndex((r) => r.id === st.editingRuleId);
            if (idx >= 0) {
              st.customRules[idx] = {
                ...st.customRules[idx],
                name,
                headerPattern,
                matchType,
                matchValue,
                replacementTag,
              };
            }
            st.editingRuleId = null;
            st.statusNotice = 'Custom rule updated';
          } else {
            st.customRules.push({
              id: 'rule_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
              enabled: true,
              name,
              headerPattern,
              matchType,
              matchValue,
              replacementTag,
            });
            st.statusNotice = 'Custom rule added';
          }
          st.ruleFormError = '';
          saveCustomRules(st.customRules);
          renderModal();
        }
      });
    });
  }

  function open(opts) {
    const ov = ensureOverlay();
    activeState = initStudioState(opts || {});
    renderModal();
    ov.hidden = false;
  }

  // Export unified public API (Browser window + CommonJS for automated testing)
  const api = {
    open,
    APP_TAG_REGISTRY,
    isValidAppTag,
    extractAppTags,
    containsAppTag,
    validateReplacementTemplate,
    splitEmailHeaderBody,
    parseHeaderBlocks,
    classifyHeader,
    classifyHeaders,
    detectSenderDomain,
    detectReplaceableValues,
    buildMirrorMessageIdPattern,
    computeResult,
    parseEmailAuthentication,
  };

  if (typeof root !== 'undefined') {
    root.HeaderStudioModal = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
