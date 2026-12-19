/* Body HTML Transform Studio — CSS Inliner (crtv1 -> crtv2) & HTML Hex Entity Encoder (crtv2 -> crtv3)
 * Shared zero-dependency module used identically by BOTH Main App (Send Page) & PMTA Pulse (Body Studio).
 * Preserves all dynamic app tags ([redirect], [url], [unsub], [fname], [n_8], [date], etc.) 100% verbatim.
 */
(function () {
  'use strict';

  const APP_TAG_RE = /(\[[A-Za-z0-9_:\-.,/ ]{1,64}\]|\{\{[A-Za-z0-9_.\- ]{1,64}\}\})/g;
  const ENTITY_RE = /^(&#[xX][0-9a-fA-F]{1,6};|&#[0-9]{1,7};|&[A-Za-z][A-Za-z0-9]{1,31};)/;
  const PSEUDO_UNINLINABLE_RE = /:(?:hover|active|focus|focus-within|focus-visible|visited|link|checked|disabled|enabled|target|before|after|first-line|first-letter|selection|placeholder|webkit-|moz-)|::/i;

  // ───────────────────────────────────────────────────────────────────────────
  // 1. BRACE-BALANCED CSS PARSER & INLINER (handles @keyframes / @media safely!)
  // ───────────────────────────────────────────────────────────────────────────

  function stripCssComments(css) {
    let out = '';
    let i = 0;
    const n = css.length;
    let quote = '';
    while (i < n) {
      const ch = css[i];
      if (quote) {
        out += ch;
        if (ch === '\\' && i + 1 < n) {
          out += css[i + 1];
          i += 2;
          continue;
        }
        if (ch === quote) quote = '';
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        i++;
        continue;
      }
      if (ch === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2);
        if (end === -1) break;
        i = end + 2;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  function splitTopLevel(str, sep) {
    const parts = [];
    let cur = '';
    let depthParen = 0;
    let depthBrack = 0;
    let quote = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (quote) {
        cur += ch;
        if (ch === '\\' && i + 1 < str.length) {
          cur += str[++i];
          continue;
        }
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
        continue;
      }
      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '[') depthBrack++;
      else if (ch === ']') depthBrack = Math.max(0, depthBrack - 1);
      else if (ch === sep && depthParen === 0 && depthBrack === 0) {
        parts.push(cur);
        cur = '';
        continue;
      }
      cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    return parts;
  }

  function parseDeclarations(declBlock) {
    const decls = [];
    const items = splitTopLevel(String(declBlock || ''), ';');
    for (const raw of items) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const colon = trimmed.indexOf(':');
      if (colon <= 0) continue;
      const prop = trimmed.slice(0, colon).trim().toLowerCase();
      let val = trimmed.slice(colon + 1).trim();
      if (!prop || !val) continue;
      let important = false;
      if (/\s*!important\s*$/i.test(val)) {
        important = true;
        val = val.replace(/\s*!important\s*$/i, '').trim();
      }
      if (!val) continue;
      decls.push({ prop, val, important });
    }
    return decls;
  }

  function calcSpecificity(sel) {
    // Strip :not(...) wrapper to count its inner selector, remove attribute values
    const cleaned = String(sel || '')
      .replace(/"(?:\\.|[^"])*"|'(?:\\.|[^'])*'/g, '')
      .replace(/:not\(([^)]*)\)/gi, ' $1 ');
    const ids = (cleaned.match(/#[A-Za-z_-][A-Za-z0-9_-]*/g) || []).length;
    const classes = (cleaned.match(/\.[A-Za-z_-][A-Za-z0-9_-]*/g) || []).length;
    const attrs = (cleaned.match(/\[[^\]]+\]/g) || []).length;
    const pseudos = (cleaned.match(/:[A-Za-z-]+(?:\([^)]*\))?/g) || []).length;
    const withoutNonTags = cleaned
      .replace(/#[A-Za-z_-][A-Za-z0-9_-]*/g, ' ')
      .replace(/\.[A-Za-z_-][A-Za-z0-9_-]*/g, ' ')
      .replace(/\[[^\]]+\]/g, ' ')
      .replace(/:[A-Za-z-]+(?:\([^)]*\))?/g, ' ')
      .replace(/[>+~*]/g, ' ');
    const tags = (withoutNonTags.match(/\b[A-Za-z][A-Za-z0-9-]*\b/g) || []).length;
    return [ids, classes + attrs + pseudos, tags];
  }

  function compareSpec(a, b) {
    if (a[0] !== b[0]) return a[0] - b[0];
    if (a[1] !== b[1]) return a[1] - b[1];
    return a[2] - b[2];
  }

  function parseCssBlocks(rawCss) {
    const css = stripCssComments(String(rawCss || ''));
    const rules = [];
    const keptBlocks = [];
    let i = 0;
    const n = css.length;
    let order = 0;

    while (i < n) {
      while (i < n && /\s/.test(css[i])) i++;
      if (i >= n) break;

      // Read prelude up to '{' or ';' (for @import/@charset)
      const start = i;
      let quote = '';
      let foundChar = '';
      while (i < n) {
        const ch = css[i];
        if (quote) {
          if (ch === '\\') { i += 2; continue; }
          if (ch === quote) quote = '';
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
        if (ch === '{' || ch === ';') { foundChar = ch; break; }
        i++;
      }
      const prelude = css.slice(start, i).trim();
      if (!foundChar) break;
      if (foundChar === ';') {
        if (prelude.startsWith('@')) keptBlocks.push(prelude + ';');
        i++;
        continue;
      }

      // Match balanced '{ ... }'
      i++; // skip '{'
      const bodyStart = i;
      let depth = 1;
      quote = '';
      while (i < n && depth > 0) {
        const ch = css[i];
        if (quote) {
          if (ch === '\\') { i += 2; continue; }
          if (ch === quote) quote = '';
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        i++;
      }
      const bodyEnd = depth === 0 ? i - 1 : i;
      const body = css.slice(bodyStart, bodyEnd).trim();

      if (!prelude) continue;
      if (prelude.startsWith('@')) {
        // Preserve @media / @keyframes / @font-face in keptBlocks (optional keep)
        keptBlocks.push(`${prelude} {\n${body}\n}`);
        continue;
      }

      const decls = parseDeclarations(body);
      if (!decls.length) continue;

      const selectors = splitTopLevel(prelude, ',').map((s) => s.trim()).filter(Boolean);
      const keptPseudoSels = [];
      for (const sel of selectors) {
        if (PSEUDO_UNINLINABLE_RE.test(sel)) {
          keptPseudoSels.push(sel);
          continue;
        }
        rules.push({
          selector: sel,
          decls,
          spec: calcSpecificity(sel),
          order: order++,
        });
      }
      if (keptPseudoSels.length) {
        keptBlocks.push(`${keptPseudoSels.join(', ')} { ${body} }`);
      }
    }
    return { rules, keptBlocks };
  }

  function inlineCss(rawHtml, opts) {
    const src = String(rawHtml || '');
    if (!src.trim()) {
      return { html: src, stats: { rulesParsed: 0, elementsStyled: 0, stylesRemoved: 0, keptBlocks: 0 } };
    }
    const cfg = {
      inlineBody: opts && opts.inlineBody !== undefined ? Boolean(opts.inlineBody) : true,
      keepAtRules: Boolean(opts && opts.keepAtRules),
      stripClasses: Boolean(opts && opts.stripClasses),
    };

    const isFullDoc = /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(src);
    const doctypeMatch = src.match(/<!doctype[^>]*>/i);
    const doctypeStr = doctypeMatch ? doctypeMatch[0] : '';

    // Temporarily shield app tags inside attributes so DOMParser never alters brackets
    const tagTokens = [];
    const shielded = src.replace(APP_TAG_RE, (m) => {
      const idx = tagTokens.length;
      tagTokens.push(m);
      return `__AURA_TAG_${idx}__`;
    });

    const parser = new DOMParser();
    const doc = parser.parseFromString(isFullDoc ? shielded : `<!DOCTYPE html><html><head></head><body>${shielded}</body></html>`, 'text/html');

    const restoreTags = (s) => String(s || '').replace(/__AURA_TAG_(\d+)__/g, (_m, idx) => tagTokens[Number(idx)] ?? _m);
    const styleEls = Array.from(doc.querySelectorAll('style'));
    let allRules = [];
    let allKept = [];
    for (const stEl of styleEls) {
      const parsed = parseCssBlocks(restoreTags(stEl.textContent || ''));
      allRules = allRules.concat(parsed.rules);
      allKept = allKept.concat(parsed.keptBlocks);
    }

    // Track per-element winning declarations
    const elMap = new Map();
    const registerDecl = (el, prop, val, important, spec, order, isInlineOrig) => {
      let props = elMap.get(el);
      if (!props) {
        props = new Map();
        elMap.set(el, props);
      }
      const prev = props.get(prop);
      if (!prev) {
        props.set(prop, { val, important, spec, order, isInlineOrig });
        return;
      }
      // Priority: important inline > important stylesheet (by spec/order) > normal inline > normal stylesheet (by spec/order)
      const rank = (entry) => {
        if (entry.important && entry.isInlineOrig) return 4;
        if (entry.important) return 3;
        if (entry.isInlineOrig) return 2;
        return 1;
      };
      const rPrev = rank(prev);
      const rCur = rank({ important, isInlineOrig });
      if (rCur > rPrev) {
        props.set(prop, { val, important, spec, order, isInlineOrig });
      } else if (rCur === rPrev) {
        const cmp = compareSpec(spec, prev.spec);
        if (cmp > 0 || (cmp === 0 && order >= prev.order)) {
          props.set(prop, { val, important, spec, order, isInlineOrig });
        }
      }
    };

    // Apply parsed CSS rules in order
    let matchedRules = 0;
    for (const rule of allRules) {
      let matches = [];
      try {
        matches = Array.from(doc.querySelectorAll(rule.selector));
      } catch (_e) {
        continue;
      }
      if (!matches.length) continue;
      matchedRules++;
      for (const el of matches) {
        const tag = el.tagName ? el.tagName.toLowerCase() : '';
        if (tag === 'html' || tag === 'head' || tag === 'style' || tag === 'meta' || tag === 'title' || tag === 'link') {
          continue;
        }
        if (tag === 'body' && !cfg.inlineBody) {
          continue;
        }
        for (const d of rule.decls) {
          registerDecl(el, d.prop, d.val, d.important, rule.spec, rule.order, false);
        }
      }
    }

    // Merge pre-existing inline styles on every styled element (and normalize style formatting)
    let inlineOrder = allRules.length + 10000;
    for (const [el] of elMap) {
      const existing = el.getAttribute('style');
      if (existing) {
        const origDecls = parseDeclarations(existing);
        for (const d of origDecls) {
          registerDecl(el, d.prop, d.val, d.important, [999, 999, 999], inlineOrder++, true);
        }
      }
    }

    // Write merged inline style attributes
    let elementsStyled = 0;
    for (const [el, props] of elMap) {
      const parts = [];
      for (const [prop, info] of props) {
        parts.push(`${prop}: ${info.val}${info.important ? ' !important' : ''}`);
      }
      if (parts.length) {
        el.setAttribute('style', parts.join('; '));
        elementsStyled++;
      }
    }

    // Optionally strip class attributes
    if (cfg.stripClasses) {
      doc.querySelectorAll('[class]').forEach((el) => el.removeAttribute('class'));
    }

    // Remove original <style> blocks (optionally keep @media / @keyframes / :hover in one slim <style>)
    const stylesRemoved = styleEls.length;
    styleEls.forEach((el) => el.remove());
    if (cfg.keepAtRules && allKept.length && doc.head) {
      const keptStyle = doc.createElement('style');
      keptStyle.textContent = '\n' + allKept.join('\n') + '\n';
      doc.head.appendChild(keptStyle);
    }

    let outHtml;
    if (isFullDoc) {
      outHtml = (doctypeStr ? doctypeStr + '\n' : '<!DOCTYPE html>\n') + doc.documentElement.outerHTML;
    } else {
      outHtml = doc.body ? doc.body.innerHTML : shielded;
    }

    // Restore shielded app tags 100% verbatim
    outHtml = outHtml.replace(/__AURA_TAG_(\d+)__/g, (_m, idx) => tagTokens[Number(idx)] ?? _m);

    return {
      html: outHtml,
      stats: {
        rulesParsed: allRules.length,
        rulesMatched: matchedRules,
        elementsStyled,
        stylesRemoved,
        keptBlocks: cfg.keepAtRules ? allKept.length : 0,
        tagsProtected: tagTokens.length,
      },
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 2. HTML TEXT-NODE HEX ENTITY ENCODER & DECODER (crtv2 -> crtv3)
  // ───────────────────────────────────────────────────────────────────────────

  function encodeTextSegmentToHex(seg, cfg, stats) {
    if (!seg) return '';

    const encodePlain = (chunk) => {
      let out = '';
      let i = 0;
      while (i < chunk.length) {
        const ch = chunk[i];
        // Always keep line breaks intact
        if (ch === '\r' || ch === '\n') {
          out += ch;
          i++;
          continue;
        }
        // Keep existing HTML entities intact (avoid double-encoding & -> &#x26;)
        if (ch === '&') {
          const rest = chunk.slice(i);
          const em = rest.match(ENTITY_RE);
          if (em) {
            out += em[1];
            i += em[1].length;
            continue;
          }
        }
        // Optional: keep spaces/tabs plain if encodeWhitespace is OFF
        if (!cfg.encodeWhitespace && (ch === ' ' || ch === '\t')) {
          out += ch;
          i++;
          continue;
        }
        const cp = chunk.codePointAt(i);
        const step = cp > 0xffff ? 2 : 1;
        out += '&#x' + cp.toString(16).toUpperCase() + ';';
        stats.charsEncoded++;
        i += step;
      }
      return out;
    };

    if (!cfg.protectAppTags) {
      return encodePlain(seg);
    }

    let out = '';
    let last = 0;
    APP_TAG_RE.lastIndex = 0;
    let m;
    while ((m = APP_TAG_RE.exec(seg)) !== null) {
      if (m.index > last) {
        out += encodePlain(seg.slice(last, m.index));
      }
      out += m[0];
      stats.tagsProtected++;
      last = m.index + m[0].length;
    }
    if (last < seg.length) {
      out += encodePlain(seg.slice(last));
    }
    return out;
  }

  function hexEncodeHtml(rawHtml, opts) {
    const src = String(rawHtml || '');
    const cfg = {
      encodeWhitespace: opts && opts.encodeWhitespace !== undefined ? Boolean(opts.encodeWhitespace) : true,
      protectAppTags: opts && opts.protectAppTags !== undefined ? Boolean(opts.protectAppTags) : true,
      encodeTitle: opts && opts.encodeTitle !== undefined ? Boolean(opts.encodeTitle) : true,
    };
    const stats = { charsEncoded: 0, tagsProtected: 0, htmlTagsSkipped: 0 };
    if (!src) return { html: '', stats };

    let out = '';
    let i = 0;
    const n = src.length;
    let inRawTag = ''; // 'style' | 'script' | 'title'

    while (i < n) {
      const ch = src[i];
      if (ch === '<') {
        // 1. HTML Comment <!-- ... -->
        if (src.startsWith('<!--', i)) {
          const end = src.indexOf('-->', i + 4);
          const stop = end === -1 ? n : end + 3;
          out += src.slice(i, stop);
          i = stop;
          continue;
        }
        // 2. DOCTYPE / processing instruction <! ... > or <? ... >
        if (src[i + 1] === '!' || src[i + 1] === '?') {
          const end = src.indexOf('>', i + 2);
          const stop = end === -1 ? n : end + 1;
          out += src.slice(i, stop);
          i = stop;
          continue;
        }
        // 3. Regular opening or closing tag <...> (respect quoted attributes)
        let j = i + 1;
        let quote = '';
        while (j < n) {
          const tc = src[j];
          if (quote) {
            if (tc === quote) quote = '';
          } else if (tc === '"' || tc === "'") {
            quote = tc;
          } else if (tc === '>') {
            j++;
            break;
          }
          j++;
        }
        const tagStr = src.slice(i, j);
        out += tagStr;
        stats.htmlTagsSkipped++;
        i = j;

        // Track <style>, <script>, <title> raw blocks
        const openM = tagStr.match(/^<\s*(style|script|title)\b[^>]*>$/i);
        if (openM && !/\/>\s*$/.test(tagStr)) {
          inRawTag = openM[1].toLowerCase();
          if (inRawTag === 'style' || inRawTag === 'script') {
            const closeRe = new RegExp(`</\\s*${inRawTag}\\s*>`, 'i');
            const rest = src.slice(i);
            const cm = closeRe.exec(rest);
            if (cm) {
              out += rest.slice(0, cm.index + cm[0].length);
              i += cm.index + cm[0].length;
            } else {
              out += rest;
              i = n;
            }
            inRawTag = '';
          }
        } else if (/^<\/\s*title\s*>$/i.test(tagStr)) {
          inRawTag = '';
        }
        continue;
      }

      // Text segment up to next '<'
      const nextLt = src.indexOf('<', i);
      const stop = nextLt === -1 ? n : nextLt;
      const seg = src.slice(i, stop);
      if (inRawTag === 'title' && !cfg.encodeTitle) {
        out += seg;
      } else {
        out += encodeTextSegmentToHex(seg, cfg, stats);
      }
      i = stop;
    }

    return { html: out, stats };
  }

  function hexDecodeHtml(rawHtml) {
    const src = String(rawHtml || '');
    let decoded = 0;
    let out = '';
    let i = 0;
    const n = src.length;

    const decodeSeg = (seg) =>
      seg.replace(/&#x([0-9a-fA-F]{1,6});|&#([0-9]{1,7});/g, (m, hex, dec) => {
        const cp = hex ? parseInt(hex, 16) : parseInt(dec, 10);
        if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return m;
        // Keep HTML syntax-breaking chars safely encoded in text nodes
        if (cp === 0x3c) return '&lt;';
        if (cp === 0x3e) return '&gt;';
        if (cp === 0x26) return '&amp;';
        decoded++;
        return String.fromCodePoint(cp);
      });

    while (i < n) {
      if (src[i] === '<') {
        if (src.startsWith('<!--', i)) {
          const end = src.indexOf('-->', i + 4);
          const stop = end === -1 ? n : end + 3;
          out += src.slice(i, stop);
          i = stop;
          continue;
        }
        let j = i + 1;
        let quote = '';
        while (j < n) {
          const tc = src[j];
          if (quote) {
            if (tc === quote) quote = '';
          } else if (tc === '"' || tc === "'") {
            quote = tc;
          } else if (tc === '>') {
            j++;
            break;
          }
          j++;
        }
        out += src.slice(i, j);
        i = j;
        continue;
      }
      const nextLt = src.indexOf('<', i);
      const stop = nextLt === -1 ? n : nextLt;
      out += decodeSeg(src.slice(i, stop));
      i = stop;
    }
    return { html: out, decoded };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 2B. IMAGE REMOVER (strips all images EXCEPT open tracking https://[redirect]/[open])
  // ───────────────────────────────────────────────────────────────────────────

  function isOpenTrackingSrc(src, keepToken) {
    const s = String(src || '').trim().toLowerCase();
    if (!s) return false;
    const tok = String(keepToken || '[open]').trim().toLowerCase();
    if (tok && s.includes(tok)) return true;
    // Always recognize canonical open-tracking patterns
    if (s.includes('[open]') || s.includes('/[open]') || s.includes('https://[redirect]/[open]') || s.includes('http://[redirect]/[open]')) {
      return true;
    }
    return false;
  }

  function stripBgUrlsFromStyleValue(styleStr) {
    const decls = parseDeclarations(styleStr);
    if (!decls.length) return { style: styleStr, stripped: 0 };
    let stripped = 0;
    const kept = [];
    for (const d of decls) {
      if (d.prop === 'background-image' && /url\s*\(/i.test(d.val)) {
        stripped++;
        continue;
      }
      if (d.prop === 'background' && /url\s*\(/i.test(d.val)) {
        // Strip url(...) while keeping any solid fallback color (e.g. #ffffff)
        const cleaned = d.val
          .replace(/url\s*\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi, '')
          .replace(/\b(no-repeat|repeat-x|repeat-y|repeat|center|top|bottom|left|right|cover|contain|fixed|scroll)\b/gi, '')
          .replace(/\s*\/\s*/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        stripped++;
        if (cleaned && /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|[a-z]+)$/i.test(cleaned)) {
          kept.push(`background-color: ${cleaned}${d.important ? ' !important' : ''}`);
        }
        continue;
      }
      kept.push(`${d.prop}: ${d.val}${d.important ? ' !important' : ''}`);
    }
    return { style: kept.join('; '), stripped };
  }

  function removeImagesHtml(rawHtml, opts) {
    const src = String(rawHtml || '');
    if (!src.trim()) {
      return {
        html: src,
        stats: { imagesRemoved: 0, openPixelsKept: 0, svgsRemoved: 0, bgStripped: 0, wrappersCleaned: 0 },
      };
    }
    const cfg = {
      keepOpenTracking: opts && opts.keepOpenTracking !== undefined ? Boolean(opts.keepOpenTracking) : true,
      keepPattern: String((opts && opts.keepPattern) || '[open]').trim() || '[open]',
      removeSvg: opts && opts.removeSvg !== undefined ? Boolean(opts.removeSvg) : true,
      removeBgImages: opts && opts.removeBgImages !== undefined ? Boolean(opts.removeBgImages) : true,
      cleanEmptyWrappers: opts && opts.cleanEmptyWrappers !== undefined ? Boolean(opts.cleanEmptyWrappers) : true,
    };

    const isFullDoc = /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(src);
    const doctypeMatch = src.match(/<!doctype[^>]*>/i);
    const doctypeStr = doctypeMatch ? doctypeMatch[0] : '';

    const tagTokens = [];
    const shielded = src.replace(APP_TAG_RE, (m) => {
      const idx = tagTokens.length;
      tagTokens.push(m);
      return `__AURA_TAG_${idx}__`;
    });
    const restoreTags = (s) => String(s || '').replace(/__AURA_TAG_(\d+)__/g, (_m, idx) => tagTokens[Number(idx)] ?? _m);

    const parser = new DOMParser();
    const doc = parser.parseFromString(
      isFullDoc ? shielded : `<!DOCTYPE html><html><head></head><body>${shielded}</body></html>`,
      'text/html'
    );

    let imagesRemoved = 0;
    let openPixelsKept = 0;
    let svgsRemoved = 0;
    let bgStripped = 0;
    let wrappersCleaned = 0;
    const touchedParents = new Set();

    // 1. Handle <picture> elements (unwrap if they hold a kept open pixel, else remove)
    Array.from(doc.querySelectorAll('picture')).forEach((pic) => {
      const imgs = Array.from(pic.querySelectorAll('img'));
      const keptImgs = cfg.keepOpenTracking
        ? imgs.filter((im) => isOpenTrackingSrc(restoreTags(im.getAttribute('src') || ''), cfg.keepPattern))
        : [];
      if (keptImgs.length) {
        keptImgs.forEach((im) => pic.parentNode && pic.parentNode.insertBefore(im, pic));
      }
      if (pic.parentNode) touchedParents.add(pic.parentNode);
      imagesRemoved += Math.max(0, imgs.length - keptImgs.length);
      pic.remove();
    });

    // 2. Remove all <img> except open-tracking pixel (https://[redirect]/[open])
    Array.from(doc.querySelectorAll('img')).forEach((img) => {
      const rawSrc = restoreTags(img.getAttribute('src') || '');
      if (cfg.keepOpenTracking && isOpenTrackingSrc(rawSrc, cfg.keepPattern)) {
        openPixelsKept++;
        return;
      }
      if (img.parentNode) touchedParents.add(img.parentNode);
      img.remove();
      imagesRemoved++;
    });

    // 3. Remove <input type="image">
    Array.from(doc.querySelectorAll('input[type="image"]')).forEach((inp) => {
      if (inp.parentNode) touchedParents.add(inp.parentNode);
      inp.remove();
      imagesRemoved++;
    });

    // 4. Remove inline <svg> graphics (optional, ON by default)
    if (cfg.removeSvg) {
      Array.from(doc.querySelectorAll('svg')).forEach((svg) => {
        if (svg.parentNode) touchedParents.add(svg.parentNode);
        svg.remove();
        svgsRemoved++;
      });
    }

    // 5. Strip CSS background-image: url(...) & HTML background="..." attributes (optional, ON by default)
    if (cfg.removeBgImages) {
      doc.querySelectorAll('[background]').forEach((el) => {
        const bg = restoreTags(el.getAttribute('background') || '');
        if (!cfg.keepOpenTracking || !isOpenTrackingSrc(bg, cfg.keepPattern)) {
          el.removeAttribute('background');
          bgStripped++;
        }
      });
      doc.querySelectorAll('[style]').forEach((el) => {
        const st = el.getAttribute('style') || '';
        if (/url\s*\(/i.test(st)) {
          const res = stripBgUrlsFromStyleValue(st);
          if (res.stripped > 0) {
            bgStripped += res.stripped;
            if (res.style) el.setAttribute('style', res.style);
            else el.removeAttribute('style');
          }
        }
      });
      doc.querySelectorAll('style').forEach((stEl) => {
        const css = stEl.textContent || '';
        if (/url\s*\(/i.test(css)) {
          let cnt = 0;
          const cleanedCss = css
            .replace(/background-image\s*:\s*[^;{}]*url\s*\([^)]*\)[^;{}]*;?/gi, () => { cnt++; return ''; })
            .replace(/url\s*\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi, () => { cnt++; return 'none'; });
          if (cnt > 0) {
            bgStripped += cnt;
            stEl.textContent = cleanedCss;
          }
        }
      });
    }

    // 6. Clean empty links & image-only wrapper containers left behind by removed images
    if (cfg.cleanEmptyWrappers) {
      const prunableTags = new Set(['a', 'figure', 'figcaption', 'picture', 'span', 'p', 'div', 'center', 'header', 'section', 'b', 'strong', 'i', 'em']);
      const isEmptyWrapper = (el) => {
        if (!el || el.nodeType !== 1) return false;
        const tag = el.tagName.toLowerCase();
        if (!prunableTags.has(tag)) return false;
        if (el.querySelector('img, input, button, textarea, select, hr, table')) return false;
        const txt = (el.textContent || '').replace(/[\u00a0\u200b-\u200d\ufeff\s]+/g, '');
        return txt.length === 0;
      };
      const queue = Array.from(touchedParents);
      while (queue.length) {
        const el = queue.shift();
        if (!el || !el.parentNode) continue;
        if (isEmptyWrapper(el)) {
          const parent = el.parentNode;
          el.remove();
          wrappersCleaned++;
          if (parent && parent.nodeType === 1) queue.push(parent);
        }
      }
    }

    let outHtml;
    if (isFullDoc) {
      outHtml = (doctypeStr ? doctypeStr + '\n' : '<!DOCTYPE html>\n') + doc.documentElement.outerHTML;
    } else {
      outHtml = doc.body ? doc.body.innerHTML : shielded;
    }

    outHtml = restoreTags(outHtml);
    return {
      html: outHtml,
      stats: {
        imagesRemoved,
        openPixelsKept,
        svgsRemoved,
        bgStripped,
        wrappersCleaned,
      },
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 3. MODAL UI (Works seamlessly in BOTH Main App & PMTA Pulse, Dark & Light)
  // ───────────────────────────────────────────────────────────────────────────

  let _overlay = null;
  let _session = null;
  let _undoStack = {};

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtBytes(n) {
    const num = Number(n || 0);
    return num >= 1024 ? `${(num / 1024).toFixed(1)} KB` : `${num} B`;
  }

  function notify(msg, kind) {
    if (typeof window.toast === 'function') {
      try { window.toast(msg, kind || 'ok'); return; } catch (_e) {}
    }
    if (typeof toast === 'function') {
      try { toast(msg, kind || 'ok'); return; } catch (_e) {}
    }
  }

  function injectStyles() {
    if (document.getElementById('bts-studio-css')) return;
    const st = document.createElement('style');
    st.id = 'bts-studio-css';
    st.textContent = `
#bts-overlay{position:fixed;inset:0;z-index:9800;background:rgba(15,23,42,0.74);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px}
#bts-overlay[hidden]{display:none !important}
.bts-dialog{width:100%;max-width:1260px;max-height:94vh;background:#0f172a;color:#f1f5f9;border:1px solid #334155;border-radius:14px;box-shadow:0 24px 70px rgba(0,0,0,0.55);display:flex;flex-direction:column;overflow:hidden;font-family:inherit}
.bts-hd{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 18px;border-bottom:1px solid #1e293b;background:#111c33;flex-wrap:wrap}
.bts-title-wrap{display:flex;align-items:center;gap:10px}
.bts-icon{width:34px;height:34px;border-radius:10px;background:linear-gradient(135deg,#6366f1,#3b82f6);display:flex;align-items:center;justify-content:center;font-size:17px;flex-shrink:0}
.bts-title{margin:0;font-size:15.5px;font-weight:700;color:#f8fafc}
.bts-sub{font-size:11.5px;color:#94a3b8;margin-top:2px}
.bts-tabs{display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap}
.bts-tab{border:1px solid #334155;background:#1e293b;color:#cbd5e1;border-radius:8px;padding:6px 12px;font-size:12.5px;font-weight:600;cursor:pointer;transition:all .15s}
.bts-tab:hover{border-color:#6366f1;color:#fff}
.bts-tab.is-on{background:linear-gradient(135deg,#4f46e5,#2563eb);border-color:#6366f1;color:#fff;box-shadow:0 2px 10px rgba(79,70,229,0.35)}
.bts-close{border:1px solid #334155;background:#1e293b;color:#cbd5e1;border-radius:8px;width:30px;height:30px;font-size:16px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.bts-close:hover{background:#334155;color:#fff}

.bts-body{padding:14px 18px;overflow-y:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:12px}
.bts-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;background:#1e293b;border:1px solid #334155}
.bts-opts{display:flex;flex-wrap:wrap;align-items:center;gap:12px}
.bts-chk{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:#e2e8f0;cursor:pointer;margin:0;user-select:none}
.bts-chk input{margin:0;accent-color:#6366f1;cursor:pointer}
.bts-btns{display:flex;flex-wrap:wrap;align-items:center;gap:7px}
.bts-btn{border:1px solid #475569;background:#0f172a;color:#e2e8f0;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;transition:all .14s;display:inline-flex;align-items:center;gap:5px}
.bts-btn:hover{border-color:#818cf8;color:#fff;background:#1e1b4b}
.bts-btn.primary{background:linear-gradient(135deg,#4f46e5,#2563eb);border-color:#6366f1;color:#fff}
.bts-btn.primary:hover{filter:brightness(1.08)}
.bts-btn.success{background:#16a34a;border-color:#22c55e;color:#fff}
.bts-btn.success:hover{background:#15803d}
.bts-btn.amber{background:linear-gradient(135deg,#d97706,#ea580c);border-color:#f59e0b;color:#fff}
.bts-btn.amber:hover{filter:brightness(1.08)}

.bts-stats{display:flex;flex-wrap:wrap;align-items:center;gap:7px;font-size:11.5px;min-height:22px}
.bts-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:#1e293b;border:1px solid #334155;color:#93c5fd}
.bts-chip.ok{background:rgba(16,185,129,0.14);border-color:rgba(16,185,129,0.4);color:#6ee7b7}
.bts-chip.warn{background:rgba(245,158,11,0.14);border-color:rgba(245,158,11,0.4);color:#fcd34d}

.bts-split{display:grid;grid-template-columns:1fr 1fr;gap:12px;min-height:380px}
@media (max-width:900px){.bts-split{grid-template-columns:1fr}}
.bts-pane{display:flex;flex-direction:column;gap:6px;min-width:0}
.bts-pane-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:700;color:#cbd5e1}
.bts-ta{width:100%;min-height:360px;height:48vh;resize:vertical;border-radius:9px;border:1px solid #334155;background:#020617;color:#e2e8f0;padding:10px 12px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.45;box-sizing:border-box}
.bts-ta:focus{outline:none;border-color:#6366f1}
.bts-preview-wrap{display:flex;justify-content:center;align-items:stretch;background:#e2e8f0;border:1px solid #334155;border-radius:9px;padding:10px;min-height:360px;height:48vh;box-sizing:border-box}
.bts-preview-wrap[hidden]{display:none !important}
.bts-iframe{width:100%;height:100%;border:0;border-radius:6px;background:#fff;transition:width .16s ease}
.bts-iframe.mobile{width:380px;max-width:100%}

.bts-ft{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 18px;border-top:1px solid #1e293b;background:#111c33;flex-wrap:wrap}
.bts-view-switch{display:inline-flex;gap:4px}
.bts-mini{border:1px solid #334155;background:#0f172a;color:#94a3b8;border-radius:6px;padding:3px 8px;font-size:11px;font-weight:600;cursor:pointer}
.bts-mini.is-on{background:#3b82f6;border-color:#60a5fa;color:#fff}
    
.bts-ai-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;width:100%}
.bts-drop{display:inline-flex;align-items:center;gap:8px;padding:6px 11px;border-radius:8px;border:1.5px dashed rgba(99,102,241,0.55);background:rgba(99,102,241,0.06);cursor:pointer;font-size:12px;font-weight:600;transition:all .15s}
.bts-drop:hover,.bts-drop.is-drag{border-color:#4f46e5;background:rgba(99,102,241,0.14)}
.bts-thumb{height:34px;max-width:68px;border-radius:5px;border:1px solid rgba(148,163,184,0.4);object-fit:cover;background:#fff}
.bts-sel,.bts-inp{border:1px solid var(--border,#cbd5e1);background:var(--bg-card,#fff);color:var(--text,#0f172a);border-radius:7px;padding:5px 8px;font-size:12px;font-weight:600}
[data-theme="dark"] .bts-sel,[data-theme="dark"] .bts-inp{background:#0f172a;border-color:#475569;color:#f1f5f9}
.bts-lang-pill{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:rgba(59,130,246,0.12);color:#1d4ed8;border:1px solid rgba(59,130,246,0.35);white-space:nowrap}
[data-theme="dark"] .bts-lang-pill{background:rgba(59,130,246,0.2);color:#93c5fd;border-color:rgba(96,165,250,0.4)}

/* Image-to-HTML Upgraded Workspace */
.bts-pipeline{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 10px;border-radius:8px;background:#0b1224;border:1px solid #26354d;font-size:11px}
.bts-pipeline[hidden]{display:none !important}
.bts-step{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:999px;background:#1e293b;border:1px solid #334155;color:#94a3b8;font-weight:600;transition:all .15s}
.bts-step.is-run{background:rgba(59,130,246,0.2);border-color:#60a5fa;color:#bfdbfe;animation:btsPulse 1.2s ease-in-out infinite}
.bts-step.is-done{background:rgba(16,185,129,0.16);border-color:rgba(16,185,129,0.45);color:#6ee7b7}
.bts-step.is-warn{background:rgba(245,158,11,0.16);border-color:rgba(245,158,11,0.45);color:#fcd34d}
.bts-step-arrow{color:#475569;font-size:10px}
@keyframes btsPulse{0%,100%{opacity:1}50%{opacity:.55}}

.bts-orig-panel,.bts-ed-panel{min-height:360px;height:48vh;overflow-y:auto;border-radius:9px;border:1px solid #334155;background:#020617;padding:12px;box-sizing:border-box;display:flex;flex-direction:column;gap:10px}
.bts-orig-panel[hidden],.bts-ed-panel[hidden]{display:none !important}
.bts-orig-img-box{flex:1;min-height:220px;display:flex;align-items:center;justify-content:center;background:repeating-conic-gradient(#1e293b 0% 25%,#0f172a 0% 50%) 50%/16px 16px;border-radius:8px;border:1px solid #1e293b;padding:10px;overflow:auto}
.bts-orig-img-box img{max-width:100%;max-height:100%;object-fit:contain;border-radius:4px;box-shadow:0 6px 24px rgba(0,0,0,0.45)}
.bts-swatch-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:11px;color:#cbd5e1}
.bts-swatch{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;background:#1e293b;border:1px solid #334155;font-family:ui-monospace,monospace;font-size:10.5px}
.bts-swatch-dot{width:11px;height:11px;border-radius:50%;border:1px solid rgba(255,255,255,0.35);display:inline-block}

.bts-ed-sec{background:#0f172a;border:1px solid #1e293b;border-radius:9px;padding:10px 11px;display:flex;flex-direction:column;gap:8px}
.bts-ed-sec-hd{font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:#93c5fd;display:flex;align-items:center;justify-content:space-between;gap:6px}
.bts-ed-grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
@media (max-width:600px){.bts-ed-grid2{grid-template-columns:1fr}}
.bts-ed-field{display:flex;flex-direction:column;gap:3px}
.bts-ed-lbl{font-size:11px;font-weight:600;color:#94a3b8}
.bts-ed-inp,.bts-ed-ta{width:100%;box-sizing:border-box;border:1px solid #334155;background:#020617;color:#f1f5f9;border-radius:6px;padding:6px 8px;font-size:12px;font-family:inherit}
.bts-ed-ta{min-height:54px;resize:vertical;line-height:1.4}
.bts-ed-inp:focus,.bts-ed-ta:focus{outline:none;border-color:#6366f1}
.bts-color-pair{display:flex;align-items:center;gap:6px}
.bts-color-pair input[type="color"]{width:30px;height:28px;border:1px solid #475569;border-radius:6px;background:transparent;padding:1px;cursor:pointer;flex-shrink:0}
.bts-cta-card{background:#111c33;border:1px solid #2b3c5e;border-radius:8px;padding:9px 10px;display:flex;flex-direction:column;gap:7px}
.bts-cta-meta{font-size:10.5px;color:#94a3b8;font-family:ui-monospace,monospace}
.bts-quick-url{border:1px solid #334155;background:#1e293b;color:#93c5fd;border-radius:5px;padding:2px 6px;font-size:10.5px;font-weight:600;cursor:pointer}
.bts-quick-url:hover{background:#2563eb;color:#fff;border-color:#60a5fa}

.bts-compare-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;width:100%;height:100%;min-height:0}
@media (max-width:720px){.bts-compare-grid{grid-template-columns:1fr}}
.bts-compare-col{display:flex;flex-direction:column;gap:5px;min-height:0;min-width:0;background:#0f172a;border:1px solid #334155;border-radius:7px;padding:6px}
.bts-compare-lbl{font-size:10.5px;font-weight:700;color:#cbd5e1;text-transform:uppercase;letter-spacing:.04em;display:flex;align-items:center;justify-content:space-between}
.bts-compare-img-wrap{flex:1;min-height:0;overflow:auto;display:flex;align-items:flex-start;justify-content:center;background:#1e293b;border-radius:5px;padding:6px}
.bts-compare-img-wrap img{max-width:100%;height:auto;border-radius:3px}

.bts-compat-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 10px;border-radius:8px;background:#0b1224;border:1px solid #26354d;font-size:11px}
.bts-compat-bar[hidden]{display:none !important}
.bts-score-pill{padding:2px 9px;border-radius:999px;font-weight:800;font-size:11.5px}
.bts-score-pill.good{background:rgba(16,185,129,0.2);color:#34d399;border:1px solid rgba(16,185,129,0.5)}
.bts-score-pill.mid{background:rgba(245,158,11,0.2);color:#fbbf24;border:1px solid rgba(245,158,11,0.5)}
.bts-score-pill.low{background:rgba(239,68,68,0.2);color:#f87171;border:1px solid rgba(239,68,68,0.5)}
.bts-logo-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:6px 9px;border-radius:8px;background:#0f172a;border:1px dashed #334155}
.bts-logo-row[hidden]{display:none !important}

        /* BTS v2 Upgrades */
        .bts-hd { padding: 10px 16px !important; gap: 8px !important; }
        .bts-sub { display: none !important; }
        .bts-title { font-size: 14.5px !important; }
        .bts-v2-strip {
          display: flex; align-items: center; justify-content: space-between;
          gap: 8px; flex-wrap: wrap;
          padding: 6px 14px; border-bottom: 1px solid rgba(148,163,184,0.22);
          background: rgba(15, 23, 42, 0.28);
        }
        [data-theme="light"] .bts-v2-strip { background: #f8fafc; }
        .bts-v2-group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .bts-preset-sel {
          padding: 4px 8px; border-radius: 7px; font-size: 12px; font-weight: 600;
          border: 1px solid rgba(148,163,184,0.35); background: rgba(15,23,42,0.55); color: inherit;
        }
        [data-theme="light"] .bts-preset-sel { background: #ffffff; color: #0f172a; border-color: #cbd5e1; }
        .bts-find-bar {
          display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
          padding: 6px 12px; border-bottom: 1px solid rgba(148,163,184,0.22);
          background: rgba(15,23,42,0.35); font-size: 12px;
        }
        [data-theme="light"] .bts-find-bar { background: #f1f5f9; }
        .bts-find-bar[hidden] { display: none !important; }
        .bts-find-inp {
          padding: 4px 8px; border-radius: 6px; font-size: 12px; width: 165px;
          border: 1px solid rgba(148,163,184,0.35); background: rgba(15,23,42,0.65); color: inherit;
        }
        [data-theme="light"] .bts-find-inp { background: #ffffff; color: #0f172a; border-color: #cbd5e1; }
        .bts-chip.is-fix { cursor: pointer; transition: transform 0.12s, filter 0.12s; }
        .bts-chip.is-fix:hover { transform: translateY(-1px); filter: brightness(1.12); }
        .bts-iframe.is-dark-mail { filter: invert(0.9) hue-rotate(180deg); }
        .bts-comp-btn {
          padding: 3px 8px; border-radius: 6px; font-size: 11.5px; font-weight: 600;
          border: 1px solid rgba(148,163,184,0.32); background: transparent; color: inherit; cursor: pointer;
        }
        .bts-comp-btn:hover { border-color: #3b82f6; background: rgba(59,130,246,0.14); }
`;
    document.head.appendChild(st);
  }

  function ensureOverlay() {
    injectStyles();
    if (_overlay && document.body.contains(_overlay)) return _overlay;
    const ov = document.createElement('div');
    ov.id = 'bts-overlay';
    ov.hidden = true;
    ov.addEventListener('click', (e) => {
      if (e.target === ov) close();
    });
    document.body.appendChild(ov);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && _overlay && !_overlay.hidden) close();
    });
    _overlay = ov;
    return ov;
  }

  function close() {
    if (_session && typeof _session._cleanupPaste === 'function') { try { _session._cleanupPaste(); } catch (_) {} }
    if (_overlay) _overlay.hidden = true;
  }


  function sanitizeHtmlForPreview(rawHtml) {
    let h = String(rawHtml || '');
    h = h.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    h = h.replace(/<(?:iframe|object|embed|applet)\b[^>]*>[\s\S]*?<\/(?:iframe|object|embed|applet)>/gi, '');
    h = h.replace(/<(?:iframe|object|embed|applet)\b[^>]*\/?>/gi, '');
    h = h.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    h = h.replace(/(href|src)\s*=\s*(["'])\s*(?:javascript|vbscript|data:text\/html):[^"']*\2/gi, '$1=$2#$2');
    return h;
  }

  function validateEmailHtmlClient(rawHtml) {
    const h = String(rawHtml || '');
    if (!h.trim()) return null;
    const tableCount = (h.match(/<table\b/gi) || []).length;
    const presCount = (h.match(/<table\b[^>]*role\s*=\s*["']presentation["']/gi) || []).length;
    const inlineCount = (h.match(/\bstyle\s*=\s*["'][^"']+/gi) || []).length;
    const bgcolorCount = (h.match(/\bbgcolor\s*=\s*["']#[0-9a-fA-F]{3,6}["']/gi) || []).length;
    const linkCount = (h.match(/<a\b[^>]*href\s*=/gi) || []).length;
    const hasViewport = /name\s*=\s*["']viewport["']/i.test(h);
    const hasMaxW = /max-width\s*:\s*\d+px/i.test(h);
    const hasSafeFont = /font-family\s*:[^;"']*(?:arial|helvetica|verdana|georgia|tahoma|sans-serif|serif)/i.test(h);
    const hasJs = /<script\b|\bon[a-z]+\s*=|javascript:/i.test(h);
    const hasFlexGrid = /display\s*:\s*(?:inline-)?(?:flex|grid)\b/i.test(h);
    const hasExtCss = /<link\b[^>]*rel\s*=\s*["']?stylesheet/i.test(h);

    const checks = [
      { ok: tableCount >= 1, level: tableCount >= 1 ? 'pass' : 'fail', label: `Tables (${tableCount})` },
      { ok: inlineCount >= 3, level: inlineCount >= 3 ? 'pass' : 'warn', label: `Inline CSS (${inlineCount})` },
      { ok: bgcolorCount >= 1, level: bgcolorCount >= 1 ? 'pass' : 'warn', label: `bgcolor (${bgcolorCount})` },
      { ok: !hasFlexGrid && !hasExtCss, level: (!hasFlexGrid && !hasExtCss) ? 'pass' : 'warn', label: 'No Flex/Grid/ExtCSS' },
      { ok: !hasJs, level: !hasJs ? 'pass' : 'fail', label: 'Zero JS' },
      { ok: hasViewport && hasMaxW, level: (hasViewport && hasMaxW) ? 'pass' : 'warn', label: 'Mobile Responsive' },
      { ok: hasSafeFont, level: hasSafeFont ? 'pass' : 'warn', label: 'Safe Fonts' },
      { ok: linkCount >= 1, level: linkCount >= 1 ? 'pass' : 'warn', label: `Links (${linkCount})` },
    ];
    let score = 100;
    for (const c of checks) {
      if (c.level === 'fail') score -= 22;
      else if (c.level === 'warn') score -= 7;
    }
    score = Math.max(10, Math.min(100, score));
    const grade = score >= 90 ? 'Excellent' : (score >= 75 ? 'Good' : 'Needs Review');
    return {
      score,
      grade,
      clients: {
        gmail: tableCount >= 1 && inlineCount >= 3 && !hasJs,
        outlook: tableCount >= 1 && bgcolorCount >= 1 && !hasFlexGrid,
        yahoo: tableCount >= 1 && inlineCount >= 3 && !hasExtCss,
        apple_mail: tableCount >= 1 && hasViewport && !hasJs,
      },
      metrics: { table_count: tableCount, pres_count: presCount, inline_style_count: inlineCount, bgcolor_count: bgcolorCount, link_count: linkCount },
      checks,
    };
  }

  function normHexColor(val, fallback) {
    const s = String(val || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
    if (/^#[0-9a-fA-F]{3}$/.test(s)) return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
    const m = s.match(/rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i);
    if (m) {
      const hx = (n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
      return '#' + hx(m[1]) + hx(m[2]) + hx(m[3]);
    }
    return fallback || '#ffffff';
  }

  function sampleImageTelemetry(srcUrl) {
    return new Promise((resolve) => {
      if (!srcUrl) return resolve({});
      const img = new Image();
      if (!srcUrl.startsWith('data:')) img.crossOrigin = 'anonymous';
      img.onerror = () => resolve({});
      img.onload = () => {
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        const out = { width: w, height: h, outer_bg: '', card_bg: '', palette: [] };
        try {
          const maxD = 120;
          const scale = Math.min(1, maxD / Math.max(w || 1, h || 1));
          const cw = Math.max(1, Math.round(w * scale));
          const ch = Math.max(1, Math.round(h * scale));
          const cv = document.createElement('canvas');
          cv.width = cw;
          cv.height = ch;
          const ctx = cv.getContext('2d');
          ctx.drawImage(img, 0, 0, cw, ch);
          const px = ctx.getImageData(0, 0, cw, ch).data;
          const toHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
          const borderBuckets = new Map();
          const allBuckets = new Map();
          const vibrantBuckets = new Map();
          const bump = (map, r, g, b, step) => {
            const k = `${Math.floor(r / step) * step},${Math.floor(g / step) * step},${Math.floor(b / step) * step}`;
            const cur = map.get(k) || { n: 0, r: 0, g: 0, b: 0 };
            cur.n++; cur.r += r; cur.g += g; cur.b += b;
            map.set(k, cur);
          };
          for (let y = 0; y < ch; y++) {
            for (let x = 0; x < cw; x++) {
              const i = (y * cw + x) * 4;
              if (px[i + 3] < 200) continue;
              const r = px[i], g = px[i + 1], b = px[i + 2];
              const isBorder = x <= 1 || y <= 1 || x >= cw - 2 || y >= ch - 2;
              if (isBorder) bump(borderBuckets, r, g, b, 12);
              bump(allBuckets, r, g, b, 16);
              if (Math.max(r, g, b) - Math.min(r, g, b) >= 55) bump(vibrantBuckets, r, g, b, 16);
            }
          }
          const avgHex = (b) => toHex(Math.round(b.r / b.n), Math.round(b.g / b.n), Math.round(b.b / b.n));
          if (borderBuckets.size) {
            const topB = Array.from(borderBuckets.values()).sort((a, b) => b.n - a.n)[0];
            out.outer_bg = avgHex(topB);
          }
          const topAll = Array.from(allBuckets.values()).sort((a, b) => b.n - a.n);
          const picked = [];
          const distinct = (c) => picked.every((p) => (Math.abs(p.r - c.r) + Math.abs(p.g - c.g) + Math.abs(p.b - c.b)) > 42);
          for (const b of topAll) {
            const c = { r: Math.round(b.r / b.n), g: Math.round(b.g / b.n), b: Math.round(b.b / b.n) };
            if (distinct(c)) picked.push(c);
            if (picked.length >= 6) break;
          }
          for (const b of Array.from(vibrantBuckets.values()).sort((a, b) => b.n - a.n).slice(0, 4)) {
            const c = { r: Math.round(b.r / b.n), g: Math.round(b.g / b.n), b: Math.round(b.b / b.n) };
            if (distinct(c)) picked.push(c);
          }
          out.palette = picked.map((c) => toHex(c.r, c.g, c.b)).slice(0, 8);
          // Card bg: most frequent light color inside center strip if different from outer_bg
          const centerLight = topAll.find((b) => {
            const hx = avgHex(b);
            const lum = (b.r + b.g + b.b) / (3 * b.n);
            return lum > 220 && hx !== out.outer_bg;
          });
          if (centerLight) out.card_bg = avgHex(centerLight);
        } catch (_e) {}
        resolve(out);
      };
      img.src = srcUrl;
    });
  }

  function lintBodyHtml(rawHtml) {
    const s = lintSummary(rawHtml);
    if (s.empty) return [];
    const badges = [];
    badges.push(s.hasOpen
      ? '<span class="bts-chip ok">✓ [open]</span>'
      : '<button type="button" class="bts-chip warn is-fix" data-bts-fix="open" title="Click to append [redirect]/[open] pixel">⚠ No [open] · +Add</button>');
    badges.push(s.hasUrl
      ? '<span class="bts-chip ok">✓ [url] CTA</span>'
      : '<span class="bts-chip warn">⚠ No [url]</span>');
    badges.push(s.hasUnsub
      ? '<span class="bts-chip ok">✓ [unsub]</span>'
      : '<button type="button" class="bts-chip warn is-fix" data-bts-fix="unsub" title="Click to add [redirect]/[unsub] footer link">⚠ No [unsub] · +Add</button>');
    badges.push(s.nonTrackingImgs === 0
      ? '<span class="bts-chip ok">✓ 0 promo &lt;img&gt;</span>'
      : `<button type="button" class="bts-chip warn is-fix" data-bts-fix="imgs" title="Click to strip promo images (keeps [open] pixel)">⚠ ${s.nonTrackingImgs} promo &lt;img&gt; · Strip</button>`);
    if (s.hasStyle) {
      badges.push('<button type="button" class="bts-chip warn is-fix" data-bts-fix="inline" title="Click to inline all &lt;style&gt; rules">⚠ &lt;style&gt; · Inline</button>');
    }
    if (s.rawExternal > 0) {
      badges.push(`<button type="button" class="bts-chip warn is-fix" data-bts-fix="links" title="Click to replace raw external links with https://[redirect]/[url]">⚠ ${s.rawExternal} raw link(s) · Wrap</button>`);
    }
    if (s.spamHits.length > 0) {
      badges.push(`<button type="button" class="bts-chip err is-fix" data-bts-fix="spam" style="background:rgba(220,38,38,0.14);color:#ef4444;border-color:rgba(220,38,38,0.35);" title="Click to clean detected spam triggers">🛡️ Spam (${s.spamHits.slice(0, 3).join(', ')}) · Clean</button>`);
    } else {
      badges.push('<span class="bts-chip ok">🛡️ 0 spam triggers</span>');
    }
    if (s.kb > 100) {
      badges.push(`<span class="bts-chip warn">⚠ ${s.kb.toFixed(1)} KB (&gt;102 KB Gmail clip)</span>`);
    }
    if (s.hasScript) {
      badges.push('<button type="button" class="bts-chip err is-fix" data-bts-fix="script" style="background:rgba(220,38,38,0.14);color:#ef4444;border-color:rgba(220,38,38,0.35);" title="Click to strip &lt;script&gt; tags">✕ &lt;script&gt; · Strip</button>');
    }
    return badges;
  }

  /* ── BTS v2: Offline Spam Scanner, Clickable Auto-Fixers, Presets & Prefs ── */
  const BTS_LS_PRESETS = 'aura_bts_presets_v2';
  const BTS_LS_PREFS = 'aura_bts_prefs_v2';

  const BTS_BUILTIN_PRESETS = [
    { key: 'telia', name: 'Telia Clean Text (Strip Img → Inline → Clean Spam)', steps: { stripImg: true, inlineCss: true, cleanSpam: true, hexEncode: false } },
    { key: 'gmx', name: 'GMX Full Pipeline (Strip Img → Inline → Clean Spam → Hex)', steps: { stripImg: true, inlineCss: true, cleanSpam: true, hexEncode: true } },
    { key: 'minimal', name: 'Gmail Safe Minimal (Strip Img → Inline CSS)', steps: { stripImg: true, inlineCss: true, cleanSpam: false, hexEncode: false } },
    { key: 'inline_hex', name: 'Inline CSS → Hex Encode', steps: { stripImg: false, inlineCss: true, cleanSpam: false, hexEncode: true } },
  ];

  const BTS_SPAM_RULES = [
    { re: /\b100%\s*free\b/gi, label: '100% FREE', fix: 'complimentary' },
    { re: /\bact\s*now\b/gi, label: 'ACT NOW', fix: 'Get started' },
    { re: /\burgent!*/gi, label: 'URGENT', fix: 'Time-sensitive' },
    { re: /\bclick\s*here\b/gi, label: 'CLICK HERE', fix: 'View details' },
    { re: /\bfree\s+money\b/gi, label: 'FREE MONEY', fix: 'bonus value' },
    { re: /\bguaranteed\s+winner\b/gi, label: 'GUARANTEED WINNER', fix: 'selected recipient' },
    { re: /!{2,}/g, label: '!!!', fix: '!' },
    { re: /\${2,}/g, label: '$$$', fix: '$' },
  ];

  function getSavedPresets() {
    let custom = [];
    try {
      const raw = localStorage.getItem(BTS_LS_PRESETS);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) custom = parsed;
      }
    } catch (_) {}
    return [...BTS_BUILTIN_PRESETS, ...custom];
  }

  function saveCustomPreset(name, steps) {
    let custom = [];
    try {
      const raw = localStorage.getItem(BTS_LS_PRESETS);
      if (raw) custom = JSON.parse(raw) || [];
    } catch (_) { custom = []; }
    const key = 'usr_' + Date.now();
    custom.push({ key, name: String(name || 'Custom Preset').trim(), steps, custom: true });
    try { localStorage.setItem(BTS_LS_PRESETS, JSON.stringify(custom.slice(-15))); } catch (_) {}
    return key;
  }

  function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(BTS_LS_PREFS) || '{}') || {}; } catch (_) { return {}; }
  }
  function savePrefs(obj) {
    try { localStorage.setItem(BTS_LS_PREFS, JSON.stringify(obj || {})); } catch (_) {}
  }

  function detectSpamWords(rawHtml) {
    const plain = String(rawHtml || '')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
    const hits = [];
    for (const r of BTS_SPAM_RULES) {
      r.re.lastIndex = 0;
      if (r.re.test(plain)) hits.push(r.label);
      r.re.lastIndex = 0;
    }
    return hits;
  }

  function cleanSpamWordsHtml(rawHtml) {
    // Only replace inside visible text nodes (never inside tags or [app_tags])
    return String(rawHtml || '').replace(/(<[^>]+>|\[[^\]]+\])|([^<\[]+)/g, (m, tok, txt) => {
      if (tok) return tok;
      let out = txt;
      for (const r of BTS_SPAM_RULES) {
        r.re.lastIndex = 0;
        out = out.replace(r.re, r.fix);
        r.re.lastIndex = 0;
      }
      return out;
    });
  }

  function lintSummary(rawHtml) {
    const html = String(rawHtml || '');
    if (!html.trim()) return { empty: true, issues: 0, kb: 0, spamHits: [] };
    const hasOpen = /\[redirect\]\/\[open\]|\[open\]/i.test(html);
    const hasUrl = /\[redirect\]\/\[url\]|\[url\]/i.test(html);
    const hasUnsub = /\[unsub\]|\[optout\]|\[redirect\]\/\[unsub\]/i.test(html);
    const imgs = html.match(/<img\b[^>]*>/gi) || [];
    let nonTrackingImgs = 0;
    for (const tag of imgs) {
      const m = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
      const src = m ? m[1] : '';
      if (!/\[redirect\]\/\[open\]|\[open\]/i.test(src)) nonTrackingImgs++;
    }
    const hrefs = html.match(/\bhref\s*=\s*["'](https?:\/\/[^"']+)["']/gi) || [];
    const rawExternal = hrefs.filter((h) => !/\[redirect\]|\[url\]|\[unsub\]|\[optout\]/i.test(h)).length;
    const hasStyle = /<style\b/i.test(html);
    const hasScript = /<script\b/i.test(html);
    const spamHits = detectSpamWords(html);
    const kb = html.length / 1024;
    const issues = (!hasOpen ? 1 : 0) + (!hasUrl ? 1 : 0) + (!hasUnsub ? 1 : 0)
      + (nonTrackingImgs > 0 ? 1 : 0) + (rawExternal > 0 ? 1 : 0)
      + (hasStyle ? 1 : 0) + (hasScript ? 1 : 0) + (spamHits.length > 0 ? 1 : 0) + (kb > 100 ? 1 : 0);
    return { empty: false, issues, kb, hasOpen, hasUrl, hasUnsub, nonTrackingImgs, rawExternal, hasStyle, hasScript, spamHits };
  }

  function runPresetOnHtml(presetKey, rawHtml) {
    const preset = getSavedPresets().find(p => p.key === presetKey) || BTS_BUILTIN_PRESETS[0];
    let cur = String(rawHtml || '');
    const notes = [];
    if (!cur.trim()) return { html: cur, preset, notes: ['Empty body'] };
    if (preset.steps.stripImg) {
      const r0 = removeImagesHtml(cur, { keepOpenTracking: true, removeSvg: true, stripBgUrls: true, cleanEmptyWrappers: true });
      cur = r0.html;
      notes.push(`Stripped ${r0.stats.imgsRemoved} img`);
    }
    if (preset.steps.inlineCss) {
      const r1 = inlineCss(cur, { inlineBody: true, keepAtRules: false, stripClasses: false });
      cur = r1.html;
      notes.push(`Inlined ${r1.stats.elementsStyled} els`);
    }
    if (preset.steps.cleanSpam) {
      const before = detectSpamWords(cur).length;
      cur = cleanSpamWordsHtml(cur);
      if (before > 0) notes.push(`Cleaned ${before} spam trigger(s)`);
    }
    if (preset.steps.hexEncode) {
      const r2 = hexEncodeHtml(cur, { encodeWhitespace: true, protectAppTags: true, encodeTitle: true });
      cur = r2.html;
      notes.push(`Hex ${r2.stats.charsEncoded.toLocaleString()} chars`);
    }
    return { html: cur, preset, notes };
  }

  function runPreset(presetKey, opts) {
    const getH = opts && typeof opts.getHtml === 'function' ? opts.getHtml : () => '';
    const applyH = opts && typeof opts.onApply === 'function' ? opts.onApply : (opts && typeof opts.setHtml === 'function' ? opts.setHtml : null);
    const raw = String(getH() || '');
    if (!raw.trim()) {
      notify('Email Body is empty — paste or load a creative first', 'err');
      return null;
    }
    const undoKey = String((opts && opts.undoKey) || 'default');
    _undoStack[undoKey] = raw;
    const res = runPresetOnHtml(presetKey, raw);
    if (applyH) applyH(res.html, { preset: res.preset.key, notes: res.notes });
    notify(`✓ ${res.preset.name.split(' (')[0]}: ${res.notes.join(' → ')}`, 'ok');
    return res;
  }

  function open(opts) {
    const ov = ensureOverlay();
    const rawTab = opts && opts.tab ? String(opts.tab) : 'inliner';
    const initialTab = (rawTab === 'hex' || rawTab === 'images' || rawTab === 'img2html' || rawTab === 'translate') ? rawTab : 'inliner';
    const undoKey = String((opts && opts.undoKey) || 'default');
    _session = {
      tab: initialTab,
      undoKey,
      getHtml: opts && typeof opts.getHtml === 'function' ? opts.getHtml : () => String((opts && opts.initialHtml) || ''),
      onApply: opts && typeof opts.onApply === 'function' ? opts.onApply : (opts && typeof opts.setHtml === 'function' ? opts.setHtml : () => {}),
      tools: (opts && opts.tools) || {},
      darkMail: false,
      stepUndo: [],
      stepRedo: [],
      outView: 'code', // 'code' | 'preview' | 'compare'
      previewMobile: false,
      leftView: initialTab === 'img2html' ? 'orig' : 'src', // 'src' | 'orig' | 'elements'
      lastOut: '',
      imgElements: null,
      imgValidation: null,
      imgTelemetry: null,
      imgPipeline: null,
    };

    const srcHtml = String(_session.getHtml() || '');

    ov.innerHTML = `
      <div class="bts-dialog" role="dialog" aria-modal="true" aria-label="Body HTML Transform Studio">
        <div class="bts-hd">
          <div class="bts-title-wrap">
            <div class="bts-icon">🧩</div>
            <div>
              <h3 class="bts-title">Body HTML Studio — Inliner, Hex, Image Remover, AI Image → HTML &amp; Translate</h3>
              <div class="bts-sub">Inline CSS, Hex-encode, strip images, convert any image into clean HTML text with AI Vision, or auto-detect &amp; translate creatives into any language.</div>
            </div>
          </div>
          <div class="bts-tabs">
            <button type="button" class="bts-tab ${initialTab === 'inliner' ? 'is-on' : ''}" data-bts-tab="inliner">🧩 CSS Inliner</button>
            <button type="button" class="bts-tab ${initialTab === 'hex' ? 'is-on' : ''}" data-bts-tab="hex">🔐 Hex Encoder</button>
            <button type="button" class="bts-tab ${initialTab === 'images' ? 'is-on' : ''}" data-bts-tab="images">🚫 Image Remover</button>
            <button type="button" class="bts-tab ${initialTab === 'img2html' ? 'is-on' : ''}" data-bts-tab="img2html">🖼️ Image → HTML</button>
            <button type="button" class="bts-tab ${initialTab === 'translate' ? 'is-on' : ''}" data-bts-tab="translate">🌐 Translate</button>
            <button type="button" class="bts-btn primary" id="bts-full-pipeline-btn" title="Full 1-click pipeline: Strip non-tracking images → Inline CSS → Hex Encode">🚀 Strip Img → Inline → Hex</button>
            <button type="button" class="bts-btn amber" id="bts-both-btn" title="1-click pipeline: Inline CSS first, then Hex Encode (crtv1 → crtv2 → crtv3)">⚡ Inline + Hex</button>
            <button type="button" class="bts-close" id="bts-close-x" title="Close">✕</button>
          </div>
        </div>

        <div class="bts-v2-strip">
          <div class="bts-v2-group">
            <select id="bts-preset-sel" class="bts-preset-sel" title="Saved 1-click Pipeline Presets">
              ${getSavedPresets().map(p => `<option value="${esc(p.key)}">⭐ ${esc(p.name)}</option>`).join('')}
            </select>
            <button type="button" class="bts-btn primary" id="bts-preset-run" style="padding:4px 10px;font-size:12px;">▶ Run Preset</button>
            <button type="button" class="bts-btn" id="bts-preset-save" style="padding:4px 9px;font-size:12px;" title="Save current pipeline toggles as a reusable preset">+ Save</button>
            <button type="button" class="bts-btn" id="bts-step-undo" disabled style="padding:4px 8px;font-size:12px;" title="Undo last step inside studio">↶ Undo</button>
            <button type="button" class="bts-btn" id="bts-step-redo" disabled style="padding:4px 8px;font-size:12px;" title="Redo step">↷</button>
          </div>
          <div class="bts-v2-group">
            <button type="button" class="bts-comp-btn" id="bts-find-toggle" title="Find &amp; Replace inside HTML (Ctrl+F)">🔎 Find/Replace</button>
            ${opts && opts.tools && opts.tools.emailTools ? '<button type="button" class="bts-comp-btn" id="bts-comp-etm" title="Open Email Tools (Tags, Homoglyph, Rephrase)">✨ Email Tools</button>' : ''}
            ${opts && opts.tools && opts.tools.template ? '<button type="button" class="bts-comp-btn" id="bts-comp-tpl" title="Load Tracking Template">🎨 Template</button>' : ''}
            ${opts && opts.tools && opts.tools.links ? '<button type="button" class="bts-comp-btn" id="bts-comp-links" title="Open Generated Tracking Links">🔗 Links</button>' : ''}
            ${opts && opts.tools && opts.tools.html2img ? '<button type="button" class="bts-comp-btn" id="bts-comp-h2i" title="Convert HTML Creative to Hosted Image">📸 HTML → Img</button>' : ''}
          </div>
        </div>
        <div class="bts-find-bar" id="bts-find-bar" hidden>
          <strong>🔎 Find &amp; Replace:</strong>
          <input type="text" id="bts-find-q" class="bts-find-inp" placeholder="Find text or URL…" />
          <input type="text" id="bts-find-r" class="bts-find-inp" placeholder="Replace with…" />
          <button type="button" class="bts-btn primary" id="bts-find-apply" style="padding:4px 9px;font-size:11.5px;">Replace All</button>
          <span id="bts-find-msg" style="opacity:.8"></span>
          <button type="button" class="bts-comp-btn" id="bts-find-close" style="margin-left:auto;">✕</button>
        </div>

        <div class="bts-body">
          <!-- Tab 1 Bar: CSS Inliner -->
          <div class="bts-bar" id="bts-bar-inliner" ${initialTab === 'inliner' ? '' : 'hidden'}>
            <div class="bts-opts">
              <label class="bts-chk"><input type="checkbox" id="bts-opt-body" checked /><span>Inline &lt;body&gt; styles</span></label>
              <label class="bts-chk"><input type="checkbox" id="bts-opt-atrules" /><span>Keep @media / :hover in &lt;style&gt;</span></label>
              <label class="bts-chk"><input type="checkbox" id="bts-opt-stripcls" /><span>Strip class attributes</span></label>
            </div>
            <div class="bts-btns">
              <button type="button" class="bts-btn primary" id="bts-run-inline">🧩 Inline CSS Now</button>
              <button type="button" class="bts-btn" id="bts-send-to-hex" title="Copy inlined output into Source and switch to Hex Encoder">Send Output → Hex Encoder</button>
            </div>
          </div>

          <!-- Tab 2 Bar: Hex Encoder -->
          <div class="bts-bar" id="bts-bar-hex" ${initialTab === 'hex' ? '' : 'hidden'}>
            <div class="bts-opts">
              <label class="bts-chk"><input type="checkbox" id="bts-opt-ws" checked /><span>Encode indentation spaces (&amp;#x20;)</span></label>
              <label class="bts-chk"><input type="checkbox" id="bts-opt-tags" checked /><span>Protect app tags ([url], [unsub], [fname]…)</span></label>
              <label class="bts-chk"><input type="checkbox" id="bts-opt-title" checked /><span>Encode &lt;title&gt; text</span></label>
            </div>
            <div class="bts-btns">
              <button type="button" class="bts-btn primary" id="bts-run-hex">🔐 Hex Encode Now</button>
              <button type="button" class="bts-btn" id="bts-run-unhex" title="Decode &#x26;#xHEX; entities back to readable text">🔓 Hex Decode</button>
            </div>
          </div>

          <!-- Tab 3 Bar: Image Remover -->
          <div class="bts-bar" id="bts-bar-images" ${initialTab === 'images' ? '' : 'hidden'}>
            <div class="bts-opts">
              <label class="bts-chk"><input type="checkbox" id="bts-opt-keep-open" checked /><span>Keep open tracking pixel (<code>https://[redirect]/[open]</code>)</span></label>
              <label class="bts-chk"><input type="checkbox" id="bts-opt-rm-svg" checked /><span>Remove &lt;svg&gt;</span></label>
              <label class="bts-chk"><input type="checkbox" id="bts-opt-rm-bg" checked /><span>Strip CSS background images</span></label>
              <label class="bts-chk"><input type="checkbox" id="bts-opt-clean-wrap" checked /><span>Clean empty image wrappers</span></label>
            </div>
            <div class="bts-btns">
              <button type="button" class="bts-btn primary" id="bts-run-rmimg">🚫 Remove Images Now</button>
              <button type="button" class="bts-btn" id="bts-img-to-inline" title="Copy clean image-free HTML into Source and switch to CSS Inliner">→ CSS Inliner</button>
              <button type="button" class="bts-btn" id="bts-img-to-hex" title="Copy clean image-free HTML into Source and switch to Hex Encoder">→ Hex Encoder</button>
            </div>
          </div>

          <!-- Tab 4 Bar: AI Image -> HTML Email Generator -->
          <div class="bts-bar" id="bts-bar-img2html" ${initialTab === 'img2html' ? '' : 'hidden'} style="flex-direction:column;align-items:stretch;gap:8px">
            <div class="bts-ai-row">
              <label class="bts-drop" id="bts-img-drop" title="Click to choose an email screenshot, drag &amp; drop, or press Ctrl+V to paste">
                <input type="file" id="bts-img-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden />
                <img id="bts-img-thumb" class="bts-thumb" hidden alt="preview" />
                <span id="bts-img-drop-lbl">📤 Upload / Drop / Paste (Ctrl+V) Screenshot</span>
              </label>
              <button type="button" class="bts-mini" id="bts-img-clear" hidden>✕ Clear</button>
              <select id="bts-img-detected-sel" class="bts-sel" style="max-width:230px;display:none" title="Convert an image already inside your Source HTML"></select>
              <input type="url" id="bts-img-url" class="bts-inp" style="flex:1;min-width:160px" placeholder="Or paste screenshot URL (https://…)" />
              <button type="button" class="bts-btn" id="bts-logo-toggle" title="Optional: attach original logo asset so the HTML uses your real logo instead of text">🏷️ + Logo Asset</button>
            </div>
            <div class="bts-logo-row" id="bts-logo-row" hidden>
              <label class="bts-drop" id="bts-logo-drop" style="padding:4px 9px;font-size:11.5px;" title="Upload original logo image (PNG/JPG/WebP/GIF)">
                <input type="file" id="bts-logo-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden />
                <img id="bts-logo-thumb" class="bts-thumb" style="height:24px" hidden alt="logo" />
                <span id="bts-logo-drop-lbl">🏷️ Upload Original Logo (optional)</span>
              </label>
              <input type="url" id="bts-logo-url" class="bts-inp" style="flex:1;min-width:180px" placeholder="Or paste hosted logo image URL (https://…/logo.png)" />
              <button type="button" class="bts-mini" id="bts-logo-clear" hidden>✕ Remove Logo</button>
            </div>
            <div class="bts-ai-row" style="justify-content:space-between">
              <div class="bts-opts">
                <select id="bts-img-style" class="bts-sel" title="Output email HTML style">
                  <option value="faithful_email">Email-Ready Faithful Layout (Table + Inline CSS)</option>
                  <option value="minimal_text">Minimal Clean Text Email (Lightweight Table)</option>
                </select>
                <select id="bts-img-link-mode" class="bts-sel" title="CTA &amp; unsubscribe link format">
                  <option value="tracking">App Tracking Links ([redirect]/[url])</option>
                  <option value="placeholder">Editable Placeholder ({{CTA_URL}})</option>
                </select>
                <label class="bts-chk"><input type="checkbox" id="bts-img-open-px" checked /><span>Open pixel (<code>[redirect]/[open]</code>)</span></label>
                <input type="text" id="bts-img-note" class="bts-inp" style="min-width:165px" placeholder="Optional note (e.g. keep exact red CTA)…" />
              </div>
              <div class="bts-btns">
                <button type="button" class="bts-btn primary" id="bts-run-img2html">🤖 Turn Image Into HTML</button>
                <button type="button" class="bts-btn" id="bts-img2html-to-trans" title="Send converted HTML into Translate tab">→ Translate</button>
                <button type="button" class="bts-btn" id="bts-img2html-to-hex" title="Send converted HTML into Hex Encoder">→ Hex</button>
              </div>
            </div>
            <div class="bts-pipeline" id="bts-img-pipeline" hidden></div>
          </div>

          <!-- Tab 5 Bar: AI Auto-Detect Language & Translate -->
          <div class="bts-bar" id="bts-bar-translate" ${initialTab === 'translate' ? '' : 'hidden'} style="flex-direction:column;align-items:stretch;gap:8px">
            <div class="bts-ai-row" style="justify-content:space-between">
              <div class="bts-opts">
                <span class="bts-lang-pill" id="bts-lang-detected">🌐 Detected: —</span>
                <button type="button" class="bts-mini" id="bts-run-detect" title="Re-detect source creative language">↻ Detect</button>
                <span style="font-size:12px;font-weight:700;opacity:.7">→</span>
                <select id="bts-lang-target" class="bts-sel" title="Choose target language">
                  <option value="English">English</option>
                  <option value="German">German (Deutsch)</option>
                  <option value="Dutch">Dutch (Nederlands)</option>
                  <option value="French">French (Français)</option>
                  <option value="Spanish">Spanish (Español)</option>
                  <option value="Italian">Italian (Italiano)</option>
                  <option value="Portuguese">Portuguese (Português)</option>
                  <option value="Portuguese (Brazil)">Portuguese (Brazil)</option>
                  <option value="Polish">Polish (Polski)</option>
                  <option value="Swedish">Swedish (Svenska)</option>
                  <option value="Danish">Danish (Dansk)</option>
                  <option value="Norwegian">Norwegian (Norsk)</option>
                  <option value="Finnish">Finnish (Suomi)</option>
                  <option value="Czech">Czech (Čeština)</option>
                  <option value="Slovak">Slovak</option>
                  <option value="Romanian">Romanian</option>
                  <option value="Hungarian">Hungarian</option>
                  <option value="Greek">Greek</option>
                  <option value="Turkish">Turkish</option>
                  <option value="Arabic">Arabic (العربية)</option>
                  <option value="Hebrew">Hebrew</option>
                  <option value="Japanese">Japanese</option>
                  <option value="Korean">Korean</option>
                  <option value="Chinese (Simplified)">Chinese (Simplified)</option>
                  <option value="Russian">Russian</option>
                  <option value="Ukrainian">Ukrainian</option>
                  <option value="Hindi">Hindi</option>
                  <option value="__custom__">✏️ Custom language…</option>
                </select>
                <input type="text" id="bts-lang-custom" class="bts-inp" style="width:165px;display:none" placeholder="Type any language…" />
                <select id="bts-lang-tone" class="bts-sel" title="Translation tone">
                  <option value="preserve">Keep Original Tone</option>
                  <option value="persuasive">Persuasive Marketing</option>
                  <option value="formal">Formal &amp; Trustworthy</option>
                  <option value="friendly">Casual &amp; Friendly</option>
                </select>
                <label class="bts-chk"><input type="checkbox" id="bts-lang-unsub" checked /><span>Translate unsub/footer text</span></label>
              </div>
              <div class="bts-btns">
                <button type="button" class="bts-btn primary" id="bts-run-translate">🌐 Translate Creative</button>
                <button type="button" class="bts-btn" id="bts-trans-to-inline" title="Copy translated HTML into Source and inline CSS">→ CSS Inliner</button>
                <button type="button" class="bts-btn" id="bts-trans-to-hex" title="Copy translated HTML into Source and Hex encode">→ Hex</button>
              </div>
            </div>
          </div>

          <div class="bts-stats" id="bts-stats"></div>
          <div class="bts-compat-bar" id="bts-compat-bar" hidden></div>
          <div class="bts-stats" id="bts-linter-bar" style="padding-top:4px;border-top:1px dashed var(--border,rgba(148,163,184,0.22));"></div>

          <div class="bts-split">
            <div class="bts-pane">
              <div class="bts-pane-hd">
                <span id="bts-left-title">${initialTab === 'img2html' ? 'Original Image &amp; Editable Elements' : `Source HTML (<span id="bts-in-size">${fmtBytes(srcHtml.length)}</span>)`}</span>
                <div class="bts-view-switch" id="bts-left-switch" ${initialTab === 'img2html' ? '' : 'hidden'}>
                  <button type="button" class="bts-mini is-on" id="bts-lv-orig">🖼️ Original</button>
                  <button type="button" class="bts-mini" id="bts-lv-ed">✏️ Edit Elements</button>
                  <button type="button" class="bts-mini" id="bts-lv-src">&lt;/&gt; Source</button>
                </div>
                <button type="button" class="bts-mini" id="bts-reload-src" ${initialTab === 'img2html' ? 'hidden' : ''} title="Reload current HTML from Email Body">↻ Reload from Body</button>
              </div>
              <textarea id="bts-src-ta" class="bts-ta" ${initialTab === 'img2html' ? 'hidden' : ''} spellcheck="false" placeholder="Paste your HTML creative here…"></textarea>
              <div class="bts-orig-panel" id="bts-orig-panel" ${initialTab === 'img2html' ? '' : 'hidden'}>
                <div class="bts-orig-img-box" id="bts-orig-img-box">
                  <div style="text-align:center;color:#94a3b8;font-size:12.5px;padding:18px;max-width:300px;line-height:1.5;">
                    <div style="font-size:28px;margin-bottom:6px;">🖼️</div>
                    <b>Upload, drop, or paste (Ctrl+V)</b> any email marketing screenshot above, then click <b>Turn Image Into HTML</b>.
                  </div>
                </div>
                <div class="bts-swatch-row" id="bts-orig-meta" hidden></div>
              </div>
              <div class="bts-ed-panel" id="bts-ed-panel" hidden>
                <div style="color:#94a3b8;font-size:12px;padding:16px;text-align:center;">Convert an image first to edit detected headings, paragraphs, CTA buttons, URLs, tracking codes &amp; colors live.</div>
              </div>
            </div>

            <div class="bts-pane">
              <div class="bts-pane-hd">
                <span>Result HTML (<span id="bts-out-size">0 B</span>)</span>
                <div class="bts-view-switch">
                  <button type="button" class="bts-mini is-on" id="bts-v-code">&lt;/&gt; Code</button>
                  <button type="button" class="bts-mini" id="bts-v-desk">🖥️ Desktop</button>
                  <button type="button" class="bts-mini" id="bts-v-mob">📱 Mobile</button>
                  <button type="button" class="bts-mini" id="bts-v-darkmail" title="Simulate Gmail / Apple Mail Dark Mode rendering">🌙 Dark Inbox</button>
                  <button type="button" class="bts-mini" id="bts-v-cmp" ${initialTab === 'img2html' ? '' : 'hidden'} title="Compare Original Image side-by-side with Live Email Preview">⚡ Compare</button>
                </div>
              </div>
              <textarea id="bts-out-ta" class="bts-ta" spellcheck="false" placeholder="Transformed HTML will appear here…"></textarea>
              <div class="bts-preview-wrap" id="bts-prev-wrap" hidden>
                <iframe id="bts-prev-iframe" class="bts-iframe" sandbox="allow-same-origin"></iframe>
              </div>
              <div class="bts-preview-wrap" id="bts-cmp-wrap" hidden style="padding:8px;background:#020617;">
                <div class="bts-compare-grid">
                  <div class="bts-compare-col">
                    <div class="bts-compare-lbl"><span>🖼️ Original Screenshot</span><span id="bts-cmp-dims" style="opacity:.7"></span></div>
                    <div class="bts-compare-img-wrap" id="bts-cmp-img-wrap"><span style="color:#94a3b8;font-size:11.5px;">No image uploaded</span></div>
                  </div>
                  <div class="bts-compare-col">
                    <div class="bts-compare-lbl"><span>✉️ Generated Email HTML</span><span id="bts-cmp-score" style="color:#6ee7b7"></span></div>
                    <iframe id="bts-cmp-iframe" class="bts-iframe" sandbox="allow-same-origin"></iframe>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="bts-ft">
          <div class="bts-btns">
            <button type="button" class="bts-btn" id="bts-undo-btn" ${_undoStack[undoKey] ? '' : 'hidden'}>↩ Undo Last Body</button>
            <button type="button" class="bts-btn" id="bts-copy-btn">📋 Copy HTML</button>
            <button type="button" class="bts-btn" id="bts-download-btn" title="Download generated email HTML as an .html file">⬇️ Download HTML</button>
          </div>
          <div class="bts-btns">
            <button type="button" class="bts-btn" id="bts-cancel-btn">Cancel</button>
            <button type="button" class="bts-btn success" id="bts-apply-btn">✓ Apply to Email Body</button>
          </div>
        </div>
      </div>
    `;

    const srcTa = document.getElementById('bts-src-ta');
    const outTa = document.getElementById('bts-out-ta');
    const inSize = document.getElementById('bts-in-size');
    const outSize = document.getElementById('bts-out-size');
    const statsEl = document.getElementById('bts-stats');
    const compatBar = document.getElementById('bts-compat-bar');
    const prevWrap = document.getElementById('bts-prev-wrap');
    const prevFrame = document.getElementById('bts-prev-iframe');
    const cmpWrap = document.getElementById('bts-cmp-wrap');
    const cmpFrame = document.getElementById('bts-cmp-iframe');
    const cmpImgWrap = document.getElementById('bts-cmp-img-wrap');
    const origPanel = document.getElementById('bts-orig-panel');
    const edPanel = document.getElementById('bts-ed-panel');
    const leftSwitch = document.getElementById('bts-left-switch');
    const leftTitle = document.getElementById('bts-left-title');
    const reloadSrcBtn = document.getElementById('bts-reload-src');
    const pipelineEl = document.getElementById('bts-img-pipeline');

    srcTa.value = srcHtml;

    let _uploadedImgDataUrl = '';
    let _uploadedImgName = '';
    let _logoDataUrl = '';
    let _logoName = '';
    let _pipelineTimer = null;

    const getActiveOrigImgSrc = () => {
      if (_uploadedImgDataUrl) return _uploadedImgDataUrl;
      const u = String(document.getElementById('bts-img-url')?.value || '').trim();
      const d = String(document.getElementById('bts-img-detected-sel')?.value || '').trim();
      return u || d || '';
    };

    const refreshPreviewIframes = (html) => {
      const safeDoc = sanitizeHtmlForPreview(html || outTa.value || srcTa.value || '');
      if (_session.outView === 'preview' && prevFrame) {
        prevFrame.srcdoc = safeDoc;
      } else if (_session.outView === 'compare' && cmpFrame) {
        cmpFrame.srcdoc = safeDoc;
      }
    };

    const renderCompatBar = (valObj) => {
      if (!compatBar) return;
      const v = valObj || validateEmailHtmlClient(outTa.value || '');
      _session.imgValidation = v;
      if (!v || _session.tab !== 'img2html') {
        compatBar.hidden = true;
        return;
      }
      compatBar.hidden = false;
      const scCls = v.score >= 90 ? 'good' : (v.score >= 75 ? 'mid' : 'low');
      const cl = v.clients || {};
      const cliHtml = [
        ['Gmail', cl.gmail],
        ['Outlook', cl.outlook],
        ['Yahoo', cl.yahoo],
        ['Apple Mail', cl.apple_mail],
      ].map(([name, ok]) => `<span class="bts-chip ${ok ? 'ok' : 'warn'}">${ok ? '✓' : '⚠'} ${name}</span>`).join('');
      const chkHtml = (v.checks || []).map((c) =>
        `<span class="bts-chip ${c.level === 'pass' ? 'ok' : 'warn'}" title="${esc(c.detail || c.label)}">${c.level === 'pass' ? '✓' : (c.level === 'fail' ? '✕' : '⚠')} ${esc(c.label)}</span>`
      ).join('');
      compatBar.innerHTML = `
        <span class="bts-score-pill ${scCls}">✉️ ${v.score}/100 · ${esc(v.grade || 'Validated')}</span>
        ${cliHtml}
        <span style="color:#475569">|</span>
        ${chkHtml}
      `;
      const cmpScore = document.getElementById('bts-cmp-score');
      if (cmpScore) cmpScore.textContent = `${v.score}/100 Email Ready`;
    };

    const renderOriginalImagePane = () => {
      const box = document.getElementById('bts-orig-img-box');
      const metaEl = document.getElementById('bts-orig-meta');
      const src = getActiveOrigImgSrc();
      if (!src) {
        if (box) {
          box.innerHTML = `<div style="text-align:center;color:#94a3b8;font-size:12.5px;padding:18px;max-width:300px;line-height:1.5;">
            <div style="font-size:28px;margin-bottom:6px;">🖼️</div>
            <b>Upload, drop, or paste (Ctrl+V)</b> any email marketing screenshot above, then click <b>Turn Image Into HTML</b>.
          </div>`;
        }
        if (metaEl) metaEl.hidden = true;
        if (cmpImgWrap) cmpImgWrap.innerHTML = '<span style="color:#94a3b8;font-size:11.5px;">No image uploaded</span>';
        return;
      }
      const safeSrc = esc(src);
      if (box) box.innerHTML = `<img src="${safeSrc}" alt="Original uploaded email screenshot" />`;
      if (cmpImgWrap) cmpImgWrap.innerHTML = `<img src="${safeSrc}" alt="Original screenshot" />`;
      const tel = _session.imgTelemetry || {};
      const dimsTxt = (tel.width && tel.height) ? `${tel.width}×${tel.height}px` : '';
      const cmpDims = document.getElementById('bts-cmp-dims');
      if (cmpDims) cmpDims.textContent = dimsTxt;
      if (metaEl) {
        const parts = [];
        if (dimsTxt) parts.push(`<span class="bts-swatch">📐 ${esc(dimsTxt)}</span>`);
        if (tel.outer_bg) parts.push(`<span class="bts-swatch"><span class="bts-swatch-dot" style="background:${esc(tel.outer_bg)}"></span>BG ${esc(tel.outer_bg)}</span>`);
        (tel.palette || []).slice(0, 6).forEach((hx) => {
          parts.push(`<span class="bts-swatch"><span class="bts-swatch-dot" style="background:${esc(hx)}"></span>${esc(hx)}</span>`);
        });
        metaEl.innerHTML = parts.join('');
        metaEl.hidden = !parts.length;
      }
    };

    const renderPipelineStages = (stages) => {
      if (!pipelineEl) return;
      if (!stages || !stages.length) {
        pipelineEl.hidden = true;
        return;
      }
      pipelineEl.hidden = false;
      pipelineEl.innerHTML = stages.map((st, idx) => {
        const cls = st.status === 'run' ? 'is-run' : (st.status === 'done' ? 'is-done' : (st.status === 'warn' ? 'is-warn' : ''));
        const ico = st.status === 'run' ? '⏳' : (st.status === 'done' ? '✓' : (st.status === 'warn' ? '⚠' : '○'));
        const det = st.detail ? ` <span style="opacity:.78;font-weight:500;">· ${esc(st.detail)}</span>` : '';
        return `${idx > 0 ? '<span class="bts-step-arrow">→</span>' : ''}<span class="bts-step ${cls}">${ico} ${esc(st.label)}${det}</span>`;
      }).join('');
    };

    const setLeftView = (view) => {
      _session.leftView = view;
      const isImgTab = _session.tab === 'img2html';
      if (leftSwitch) leftSwitch.hidden = !isImgTab;
      if (reloadSrcBtn) reloadSrcBtn.hidden = isImgTab && view !== 'src';
      if (!isImgTab) {
        srcTa.hidden = false;
        if (origPanel) origPanel.hidden = true;
        if (edPanel) edPanel.hidden = true;
        if (leftTitle) leftTitle.innerHTML = `Source HTML (<span id="bts-in-size">${fmtBytes((srcTa.value || '').length)}</span>)`;
        return;
      }
      document.getElementById('bts-lv-orig')?.classList.toggle('is-on', view === 'orig');
      document.getElementById('bts-lv-ed')?.classList.toggle('is-on', view === 'elements');
      document.getElementById('bts-lv-src')?.classList.toggle('is-on', view === 'src');
      srcTa.hidden = view !== 'src';
      if (origPanel) origPanel.hidden = view !== 'orig';
      if (edPanel) edPanel.hidden = view !== 'elements';
      if (leftTitle) {
        leftTitle.innerHTML = view === 'orig'
          ? '🖼️ Original Screenshot'
          : (view === 'elements'
            ? '✏️ Editable Email Elements'
            : `Source HTML (<span id="bts-in-size">${fmtBytes((srcTa.value || '').length)}</span>)`);
      }
      if (view === 'orig') renderOriginalImagePane();
    };

    const setResult = (html, chipsHtml) => {
      _session.lastOut = html;
      outTa.value = html;
      const curInSize = document.getElementById('bts-in-size');
      if (curInSize) curInSize.textContent = fmtBytes((srcTa.value || '').length);
      outSize.textContent = fmtBytes(html.length);
      if (typeof updateLinter === 'function') updateLinter(html);
      statsEl.innerHTML = chipsHtml || '';
      if (_session.tab === 'img2html') {
        renderCompatBar(_session.imgValidation || validateEmailHtmlClient(html));
      }
      refreshPreviewIframes(html);
    };

    const setOutView = (mode) => {
      _session.outView = mode === 'code' ? 'code' : (mode === 'compare' ? 'compare' : 'preview');
      _session.previewMobile = mode === 'mobile';
      document.getElementById('bts-v-code')?.classList.toggle('is-on', mode === 'code');
      document.getElementById('bts-v-desk')?.classList.toggle('is-on', mode === 'desktop');
      document.getElementById('bts-v-mob')?.classList.toggle('is-on', mode === 'mobile');
      document.getElementById('bts-v-cmp')?.classList.toggle('is-on', mode === 'compare');
      outTa.hidden = mode !== 'code';
      prevWrap.hidden = mode !== 'desktop' && mode !== 'mobile';
      if (cmpWrap) cmpWrap.hidden = mode !== 'compare';
      prevFrame.classList.toggle('mobile', mode === 'mobile');
      if (mode === 'compare') renderOriginalImagePane();
      if (mode !== 'code') {
        refreshPreviewIframes(outTa.value || srcTa.value || '');
      }
    };

    // ── Live Two-Way Editable Elements Engine ────────────────────────────────
    const mutateGeneratedHtml = (mutatorFn) => {
      const src = String(outTa.value || '');
      if (!src.trim()) return;
      const isFullDoc = /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(src);
      const doctypeMatch = src.match(/<!doctype[^>]*>/i);
      const doctypeStr = doctypeMatch ? doctypeMatch[0] : '<!DOCTYPE html>';
      const tagTokens = [];
      const shielded = src.replace(APP_TAG_RE, (m) => {
        const idx = tagTokens.length;
        tagTokens.push(m);
        return `__AURA_TAG_${idx}__`;
      });
      const restoreTags = (s) => String(s || '').replace(/__AURA_TAG_(\d+)__/g, (_m, idx) => tagTokens[Number(idx)] ?? _m);
      const parser = new DOMParser();
      const doc = parser.parseFromString(
        isFullDoc ? shielded : `<!DOCTYPE html><html><head></head><body>${shielded}</body></html>`,
        'text/html'
      );
      const changed = mutatorFn(doc, restoreTags);
      if (changed === false) return;
      let nextHtml = isFullDoc
        ? (doctypeStr + '\n' + doc.documentElement.outerHTML)
        : (doc.body ? doc.body.innerHTML : shielded);
      nextHtml = restoreTags(nextHtml);
      _session.lastOut = nextHtml;
      outTa.value = nextHtml;
      outSize.textContent = fmtBytes(nextHtml.length);
      updateLinter(nextHtml);
      _session.imgValidation = validateEmailHtmlClient(nextHtml);
      renderCompatBar(_session.imgValidation);
      refreshPreviewIframes(nextHtml);
    };

    const setInlineCssProp = (el, prop, val) => {
      if (!el) return;
      const cur = String(el.getAttribute('style') || '');
      const parts = cur.split(';').map((s) => s.trim()).filter(Boolean);
      const low = prop.toLowerCase();
      let found = false;
      const out = parts.map((p) => {
        const c = p.indexOf(':');
        if (c > 0 && p.slice(0, c).trim().toLowerCase() === low) {
          found = true;
          return `${prop}:${val}`;
        }
        return p;
      });
      if (!found) out.push(`${prop}:${val}`);
      el.setAttribute('style', out.join(';') + ';');
    };

    const getInlineCssProp = (el, prop) => {
      if (!el) return '';
      const cur = String(el.getAttribute('style') || '');
      const low = prop.toLowerCase();
      for (const p of cur.split(';')) {
        const c = p.indexOf(':');
        if (c > 0 && p.slice(0, c).trim().toLowerCase() === low) {
          return p.slice(c + 1).replace(/!important/i, '').trim();
        }
      }
      return '';
    };

    const buildEditableStateFromHtml = (html, aiEls) => {
      const parser = new DOMParser();
      const tagTokens = [];
      const shielded = String(html || '').replace(APP_TAG_RE, (m) => {
        const idx = tagTokens.length;
        tagTokens.push(m);
        return `__AURA_TAG_${idx}__`;
      });
      const restore = (s) => String(s || '').replace(/__AURA_TAG_(\d+)__/g, (_m, idx) => tagTokens[Number(idx)] ?? _m);
      const doc = parser.parseFromString(shielded, 'text/html');
      const ai = (aiEls && typeof aiEls === 'object') ? aiEls : {};

      // Outer background
      const bodyBg = doc.body?.getAttribute('bgcolor') || getInlineCssProp(doc.body, 'background-color');
      const outerTbl = doc.querySelector('body > table');
      const outerTd = outerTbl?.querySelector('tr > td');
      const detectedOuterBg = normHexColor(
        bodyBg || outerTbl?.getAttribute('bgcolor') || getInlineCssProp(outerTbl, 'background-color') || outerTd?.getAttribute('bgcolor') || ai.outer_bg,
        '#f4f5f7'
      );

      // Card container background
      const cardTbl = doc.querySelector('table.email-container')
        || Array.from(doc.querySelectorAll('table')).find((t) => {
          if (t === outerTbl) return false;
          const w = Number(t.getAttribute('width') || 0);
          const mw = getInlineCssProp(t, 'max-width');
          return (w >= 480 && w <= 720) || /5\d\dpx|6\d\dpx/i.test(mw);
        });
      const detectedCardBg = normHexColor(
        cardTbl?.getAttribute('bgcolor') || getInlineCssProp(cardTbl, 'background-color') || ai.card_bg,
        '#ffffff'
      );

      // Extract CTA anchors from DOM (nested table buttons or styled CTA anchors)
      const domAnchors = Array.from(doc.querySelectorAll('a[href]')).filter((a) => {
        const href = restore(a.getAttribute('href') || '');
        const txt = restore(a.textContent || '').trim();
        if (!txt || /unsub|optout|abmeld|afmeld|désinscri/i.test(href + ' ' + txt)) return false;
        const td = a.closest('td');
        const tdBg = td?.getAttribute('bgcolor') || getInlineCssProp(td, 'background-color');
        const aBg = getInlineCssProp(a, 'background-color');
        const disp = getInlineCssProp(a, 'display');
        const pad = getInlineCssProp(a, 'padding');
        return Boolean(tdBg || aBg || /inline-block|block/i.test(disp) || pad);
      });

      const ctaButtons = domAnchors.map((a, idx) => {
        const td = a.closest('td');
        const tbl = a.closest('table');
        const txt = restore(a.textContent || '').trim();
        const href = restore(a.getAttribute('href') || '');
        const aiMatch = (ai.cta_buttons || []).find((b) => String(b.text || '').trim().toLowerCase() === txt.toLowerCase()) || (ai.cta_buttons || [])[idx] || {};
        const bgRaw = td?.getAttribute('bgcolor') || getInlineCssProp(td, 'background-color') || getInlineCssProp(a, 'background-color') || aiMatch.bg_color || '#2563eb';
        const fgRaw = getInlineCssProp(a, 'color') || aiMatch.text_color || '#ffffff';
        const radRaw = getInlineCssProp(td, 'border-radius') || getInlineCssProp(a, 'border-radius') || String(aiMatch.border_radius_px || '6');
        const radNum = parseInt(radRaw, 10);
        const alignVal = (tbl?.getAttribute('align') || td?.getAttribute('align') || aiMatch.align || 'center').toLowerCase();
        const fzRaw = parseInt(getInlineCssProp(a, 'font-size') || String(aiMatch.font_size_px || '16'), 10);
        return {
          idx,
          origText: txt,
          text: txt,
          url: href || ai.cta_default_href || 'https://[redirect]/[url]',
          bg_color: normHexColor(bgRaw, '#2563eb'),
          text_color: normHexColor(fgRaw, '#ffffff'),
          border_radius_px: Number.isNaN(radNum) ? 6 : radNum,
          font_size_px: Number.isNaN(fzRaw) ? 16 : fzRaw,
          align: ['left', 'center', 'right'].includes(alignVal) ? alignVal : 'center',
          width_px: aiMatch.width_px || 0,
          height_px: aiMatch.height_px || 0,
        };
      });

      // Heading
      const hEl = doc.querySelector('h1, h2');
      const domHeading = hEl ? restore(hEl.textContent || '').trim() : '';
      const heading = domHeading || String(ai.heading || '').trim();

      // Paragraphs
      let paragraphs = Array.from(doc.querySelectorAll('p'))
        .map((p) => restore(p.textContent || '').replace(/\s+/g, ' ').trim())
        .filter((t) => t.length >= 4 && t !== heading && !/unsub|opt-out|opt out/i.test(t))
        .slice(0, 10);
      if (!paragraphs.length && Array.isArray(ai.paragraphs) && ai.paragraphs.length) {
        paragraphs = ai.paragraphs.map((p) => String(p || '').trim()).filter(Boolean).slice(0, 10);
      }

      const dynamicValues = Array.isArray(ai.dynamic_values)
        ? ai.dynamic_values.map((dv) => ({
            label: String(dv.label || 'Dynamic Value'),
            value: String(dv.value || ''),
            origValue: String(dv.value || ''),
            kind: String(dv.kind || 'other'),
          })).filter((dv) => dv.value)
        : [];

      return {
        outer_bg: detectedOuterBg,
        card_bg: detectedCardBg,
        heading,
        origHeading: heading,
        paragraphs: paragraphs.map((t) => ({ text: t, origText: t })),
        dynamic_values: dynamicValues,
        cta_buttons: ctaButtons,
        non_html_elements: Array.isArray(ai.non_html_elements) ? ai.non_html_elements : [],
      };
    };

    const renderEditableElementsPane = (state) => {
      if (!edPanel) return;
      _session.imgElements = state;
      const btnEdTab = document.getElementById('bts-lv-ed');
      if (!state) {
        if (btnEdTab) btnEdTab.textContent = '✏️ Edit Elements';
        edPanel.innerHTML = '<div style="color:#94a3b8;font-size:12px;padding:16px;text-align:center;">Convert an image first to edit detected headings, paragraphs, CTA buttons, URLs, tracking codes &amp; colors live.</div>';
        return;
      }
      const totalItems = (state.cta_buttons?.length || 0) + (state.heading ? 1 : 0) + (state.paragraphs?.length || 0) + (state.dynamic_values?.length || 0);
      if (btnEdTab) btnEdTab.textContent = `✏️ Edit Elements (${totalItems})`;

      const nonHtmlNote = (state.non_html_elements && state.non_html_elements.length)
        ? `<div class="bts-ed-sec" style="border-color:rgba(245,158,11,0.45);background:rgba(245,158,11,0.08);">
            <div class="bts-ed-sec-hd" style="color:#fcd34d;">🖼️ Complex Visual Assets Detected</div>
            <div style="font-size:11.5px;color:#e2e8f0;line-height:1.45;">${state.non_html_elements.map((x) => `• ${esc(x)}`).join('<br/>')}</div>
            <div style="font-size:11px;color:#94a3b8;">Tip: Attach your real logo via <b>🏷️ + Logo Asset</b> above to embed the original image asset cleanly.</div>
          </div>`
        : '';

      const ctaHtml = (state.cta_buttons && state.cta_buttons.length)
        ? state.cta_buttons.map((b, i) => `
          <div class="bts-cta-card" data-cta-idx="${i}">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
              <span style="font-size:11.5px;font-weight:700;color:#f8fafc;">CTA Button #${i + 1}</span>
              <span class="bts-cta-meta">${b.width_px && b.height_px ? `${b.width_px}×${b.height_px}px · ` : ''}${b.font_size_px}px · radius ${b.border_radius_px}px</span>
            </div>
            <div class="bts-ed-grid2">
              <div class="bts-ed-field">
                <label class="bts-ed-lbl">Button Text</label>
                <input type="text" class="bts-ed-inp bts-ed-cta-txt" data-idx="${i}" value="${esc(b.text)}" />
              </div>
              <div class="bts-ed-field">
                <label class="bts-ed-lbl" style="display:flex;justify-content:space-between;align-items:center;">
                  <span>CTA URL</span>
                  <span style="display:inline-flex;gap:4px;">
                    <button type="button" class="bts-quick-url" data-qurl-idx="${i}" data-qurl="https://[redirect]/[url]">[redirect]/[url]</button>
                    <button type="button" class="bts-quick-url" data-qurl-idx="${i}" data-qurl="{{CTA_URL}}">{{CTA_URL}}</button>
                  </span>
                </label>
                <input type="text" class="bts-ed-inp bts-ed-cta-url" data-idx="${i}" value="${esc(b.url)}" placeholder="https://[redirect]/[url]" />
              </div>
            </div>
            <div class="bts-ed-grid2">
              <div class="bts-ed-field">
                <label class="bts-ed-lbl">Button Background</label>
                <div class="bts-color-pair">
                  <input type="color" class="bts-ed-cta-bg-pick" data-idx="${i}" value="${esc(b.bg_color)}" />
                  <input type="text" class="bts-ed-inp bts-ed-cta-bg-hex" data-idx="${i}" value="${esc(b.bg_color)}" />
                </div>
              </div>
              <div class="bts-ed-field">
                <label class="bts-ed-lbl">Text Color</label>
                <div class="bts-color-pair">
                  <input type="color" class="bts-ed-cta-fg-pick" data-idx="${i}" value="${esc(b.text_color)}" />
                  <input type="text" class="bts-ed-inp bts-ed-cta-fg-hex" data-idx="${i}" value="${esc(b.text_color)}" />
                </div>
              </div>
            </div>
            <div class="bts-ed-grid2">
              <div class="bts-ed-field">
                <label class="bts-ed-lbl">Border Radius (px)</label>
                <input type="number" min="0" max="50" class="bts-ed-inp bts-ed-cta-rad" data-idx="${i}" value="${b.border_radius_px}" />
              </div>
              <div class="bts-ed-field">
                <label class="bts-ed-lbl">Alignment</label>
                <select class="bts-ed-inp bts-ed-cta-align" data-idx="${i}">
                  <option value="left" ${b.align === 'left' ? 'selected' : ''}>Left</option>
                  <option value="center" ${b.align === 'center' ? 'selected' : ''}>Center</option>
                  <option value="right" ${b.align === 'right' ? 'selected' : ''}>Right</option>
                </select>
              </div>
            </div>
          </div>
        `).join('')
        : '<div style="font-size:11.5px;color:#94a3b8;">No CTA button detected in this HTML.</div>';

      const dynHtml = (state.dynamic_values && state.dynamic_values.length)
        ? `<div class="bts-ed-sec">
            <div class="bts-ed-sec-hd"><span>🔖 Tracking Codes &amp; Dynamic Values (${state.dynamic_values.length})</span></div>
            <div class="bts-ed-grid2">
              ${state.dynamic_values.map((dv, i) => `
                <div class="bts-ed-field">
                  <label class="bts-ed-lbl">${esc(dv.label)}</label>
                  <input type="text" class="bts-ed-inp bts-ed-dyn" data-idx="${i}" value="${esc(dv.value)}" />
                </div>
              `).join('')}
            </div>
          </div>`
        : '';

      const paraHtml = (state.paragraphs && state.paragraphs.length)
        ? state.paragraphs.map((p, i) => `
          <div class="bts-ed-field">
            <label class="bts-ed-lbl">Paragraph #${i + 1}</label>
            <textarea class="bts-ed-ta bts-ed-para" data-idx="${i}">${esc(p.text)}</textarea>
          </div>
        `).join('')
        : '<div style="font-size:11.5px;color:#94a3b8;">No body paragraphs detected.</div>';

      edPanel.innerHTML = `
        <div class="bts-ed-sec">
          <div class="bts-ed-sec-hd">
            <span>🎨 Background Colors</span>
            <button type="button" class="bts-mini" id="bts-ed-resync" title="Re-read editable elements from current HTML code">↻ Sync from Code</button>
          </div>
          <div class="bts-ed-grid2">
            <div class="bts-ed-field">
              <label class="bts-ed-lbl">Page / Canvas Background</label>
              <div class="bts-color-pair">
                <input type="color" id="bts-ed-outer-bg-pick" value="${esc(state.outer_bg)}" />
                <input type="text" class="bts-ed-inp" id="bts-ed-outer-bg-hex" value="${esc(state.outer_bg)}" />
              </div>
            </div>
            <div class="bts-ed-field">
              <label class="bts-ed-lbl">Card / Container Background</label>
              <div class="bts-color-pair">
                <input type="color" id="bts-ed-card-bg-pick" value="${esc(state.card_bg)}" />
                <input type="text" class="bts-ed-inp" id="bts-ed-card-bg-hex" value="${esc(state.card_bg)}" />
              </div>
            </div>
          </div>
        </div>

        <div class="bts-ed-sec">
          <div class="bts-ed-sec-hd"><span>🔘 CTA Buttons (${state.cta_buttons?.length || 0})</span></div>
          ${ctaHtml}
        </div>

        ${dynHtml}

        <div class="bts-ed-sec">
          <div class="bts-ed-sec-hd"><span>📝 Main Heading &amp; Paragraphs</span></div>
          ${state.heading ? `
            <div class="bts-ed-field">
              <label class="bts-ed-lbl">Main Heading</label>
              <input type="text" class="bts-ed-inp" id="bts-ed-heading" value="${esc(state.heading)}" />
            </div>` : ''}
          ${paraHtml}
        </div>

        ${nonHtmlNote}
      `;

      // Helper to locate nth CTA anchor inside parsed DOM
      const findCtaAnchor = (doc, restore, idx, prevText) => {
        const list = Array.from(doc.querySelectorAll('a[href]')).filter((a) => {
          const href = restore(a.getAttribute('href') || '');
          const txt = restore(a.textContent || '').trim();
          if (!txt || /unsub|optout|abmeld|afmeld|désinscri/i.test(href + ' ' + txt)) return false;
          const td = a.closest('td');
          const tdBg = td?.getAttribute('bgcolor') || getInlineCssProp(td, 'background-color');
          const aBg = getInlineCssProp(a, 'background-color');
          return Boolean(tdBg || aBg || /inline-block|block/i.test(getInlineCssProp(a, 'display')) || getInlineCssProp(a, 'padding'));
        });
        if (list[idx]) return list[idx];
        return list.find((a) => restore(a.textContent || '').trim() === prevText) || null;
      };

      // Bind Background Color Editors
      const applyOuterBg = (hex) => {
        if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
        const oldBg = state.outer_bg;
        state.outer_bg = hex.toLowerCase();
        mutateGeneratedHtml((doc) => {
          if (doc.body) {
            doc.body.setAttribute('bgcolor', state.outer_bg);
            setInlineCssProp(doc.body, 'background-color', state.outer_bg);
          }
          const outerTbl = doc.querySelector('body > table');
          if (outerTbl) {
            outerTbl.setAttribute('bgcolor', state.outer_bg);
            setInlineCssProp(outerTbl, 'background-color', state.outer_bg);
            const outerTd = outerTbl.querySelector('tr > td');
            if (outerTd) {
              const tdBg = normHexColor(outerTd.getAttribute('bgcolor') || getInlineCssProp(outerTd, 'background-color'), '');
              if (!tdBg || tdBg === oldBg) {
                outerTd.setAttribute('bgcolor', state.outer_bg);
                setInlineCssProp(outerTd, 'background-color', state.outer_bg);
              }
            }
          }
        });
      };
      const applyCardBg = (hex) => {
        if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
        const oldBg = state.card_bg;
        state.card_bg = hex.toLowerCase();
        mutateGeneratedHtml((doc) => {
          const outerTbl = doc.querySelector('body > table');
          const cardTbl = doc.querySelector('table.email-container')
            || Array.from(doc.querySelectorAll('table')).find((t) => {
              if (t === outerTbl) return false;
              const w = Number(t.getAttribute('width') || 0);
              const mw = getInlineCssProp(t, 'max-width');
              return (w >= 480 && w <= 720) || /5\d\dpx|6\d\dpx/i.test(mw);
            });
          if (!cardTbl) return false;
          cardTbl.setAttribute('bgcolor', state.card_bg);
          setInlineCssProp(cardTbl, 'background-color', state.card_bg);
          Array.from(cardTbl.querySelectorAll(':scope > tbody > tr > td, :scope > tr > td')).forEach((td) => {
            const tdBg = normHexColor(td.getAttribute('bgcolor') || getInlineCssProp(td, 'background-color'), '');
            if (tdBg && tdBg === oldBg) {
              td.setAttribute('bgcolor', state.card_bg);
              setInlineCssProp(td, 'background-color', state.card_bg);
            }
          });
        });
      };

      const obPick = document.getElementById('bts-ed-outer-bg-pick');
      const obHex = document.getElementById('bts-ed-outer-bg-hex');
      obPick?.addEventListener('input', () => { if (obHex) obHex.value = obPick.value; applyOuterBg(obPick.value); });
      obHex?.addEventListener('change', () => { const hx = normHexColor(obHex.value, ''); if (hx) { obHex.value = hx; if (obPick) obPick.value = hx; applyOuterBg(hx); } });

      const cbPick = document.getElementById('bts-ed-card-bg-pick');
      const cbHex = document.getElementById('bts-ed-card-bg-hex');
      cbPick?.addEventListener('input', () => { if (cbHex) cbHex.value = cbPick.value; applyCardBg(cbPick.value); });
      cbHex?.addEventListener('change', () => { const hx = normHexColor(cbHex.value, ''); if (hx) { cbHex.value = hx; if (cbPick) cbPick.value = hx; applyCardBg(hx); } });

      document.getElementById('bts-ed-resync')?.addEventListener('click', () => {
        renderEditableElementsPane(buildEditableStateFromHtml(outTa.value || '', _session.imgElements));
        notify('Synced editable elements from HTML code', 'ok');
      });

      // Bind CTA Button Editors
      edPanel.querySelectorAll('.bts-ed-cta-txt').forEach((inp) => {
        inp.addEventListener('input', () => {
          const i = Number(inp.dataset.idx);
          const b = state.cta_buttons[i];
          if (!b) return;
          const prev = b.text;
          b.text = inp.value;
          mutateGeneratedHtml((doc, restore) => {
            const a = findCtaAnchor(doc, restore, i, prev);
            if (!a) return false;
            a.textContent = b.text;
          });
        });
      });
      const updateCtaUrl = (i, newUrl) => {
        const b = state.cta_buttons[i];
        if (!b) return;
        const cleanUrl = String(newUrl || '').trim();
        if (/^\s*(?:javascript|vbscript|data:text\/html):/i.test(cleanUrl)) {
          notify('Blocked unsafe URL protocol', 'err');
          return;
        }
        b.url = cleanUrl || '#';
        mutateGeneratedHtml((doc, restore) => {
          const a = findCtaAnchor(doc, restore, i, b.text);
          if (!a) return false;
          a.setAttribute('href', b.url);
        });
      };
      edPanel.querySelectorAll('.bts-ed-cta-url').forEach((inp) => {
        inp.addEventListener('input', () => updateCtaUrl(Number(inp.dataset.idx), inp.value));
      });
      edPanel.querySelectorAll('.bts-quick-url').forEach((btn) => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.qurlIdx);
          const u = btn.dataset.qurl || '';
          const inp = edPanel.querySelector(`.bts-ed-cta-url[data-idx="${i}"]`);
          if (inp) inp.value = u;
          updateCtaUrl(i, u);
        });
      });

      const updateCtaBg = (i, hex) => {
        if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
        const b = state.cta_buttons[i];
        if (!b) return;
        b.bg_color = hex.toLowerCase();
        mutateGeneratedHtml((doc, restore) => {
          const a = findCtaAnchor(doc, restore, i, b.text);
          if (!a) return false;
          const td = a.closest('td');
          if (td) {
            td.setAttribute('bgcolor', b.bg_color);
            setInlineCssProp(td, 'background-color', b.bg_color);
          }
          if (getInlineCssProp(a, 'background-color')) {
            setInlineCssProp(a, 'background-color', b.bg_color);
          }
        });
      };
      edPanel.querySelectorAll('.bts-ed-cta-bg-pick').forEach((pk) => {
        pk.addEventListener('input', () => {
          const i = Number(pk.dataset.idx);
          const hxInp = edPanel.querySelector(`.bts-ed-cta-bg-hex[data-idx="${i}"]`);
          if (hxInp) hxInp.value = pk.value;
          updateCtaBg(i, pk.value);
        });
      });
      edPanel.querySelectorAll('.bts-ed-cta-bg-hex').forEach((hxInp) => {
        hxInp.addEventListener('change', () => {
          const i = Number(hxInp.dataset.idx);
          const hx = normHexColor(hxInp.value, '');
          if (!hx) return;
          hxInp.value = hx;
          const pk = edPanel.querySelector(`.bts-ed-cta-bg-pick[data-idx="${i}"]`);
          if (pk) pk.value = hx;
          updateCtaBg(i, hx);
        });
      });

      const updateCtaFg = (i, hex) => {
        if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
        const b = state.cta_buttons[i];
        if (!b) return;
        b.text_color = hex.toLowerCase();
        mutateGeneratedHtml((doc, restore) => {
          const a = findCtaAnchor(doc, restore, i, b.text);
          if (!a) return false;
          setInlineCssProp(a, 'color', b.text_color);
        });
      };
      edPanel.querySelectorAll('.bts-ed-cta-fg-pick').forEach((pk) => {
        pk.addEventListener('input', () => {
          const i = Number(pk.dataset.idx);
          const hxInp = edPanel.querySelector(`.bts-ed-cta-fg-hex[data-idx="${i}"]`);
          if (hxInp) hxInp.value = pk.value;
          updateCtaFg(i, pk.value);
        });
      });
      edPanel.querySelectorAll('.bts-ed-cta-fg-hex').forEach((hxInp) => {
        hxInp.addEventListener('change', () => {
          const i = Number(hxInp.dataset.idx);
          const hx = normHexColor(hxInp.value, '');
          if (!hx) return;
          hxInp.value = hx;
          const pk = edPanel.querySelector(`.bts-ed-cta-fg-pick[data-idx="${i}"]`);
          if (pk) pk.value = hx;
          updateCtaFg(i, hx);
        });
      });

      edPanel.querySelectorAll('.bts-ed-cta-rad').forEach((inp) => {
        inp.addEventListener('input', () => {
          const i = Number(inp.dataset.idx);
          const b = state.cta_buttons[i];
          const px = Math.max(0, Math.min(50, Number(inp.value || 0)));
          if (!b) return;
          b.border_radius_px = px;
          mutateGeneratedHtml((doc, restore) => {
            const a = findCtaAnchor(doc, restore, i, b.text);
            if (!a) return false;
            const td = a.closest('td');
            if (td) setInlineCssProp(td, 'border-radius', `${px}px`);
            setInlineCssProp(a, 'border-radius', `${px}px`);
          });
        });
      });

      edPanel.querySelectorAll('.bts-ed-cta-align').forEach((sel) => {
        sel.addEventListener('change', () => {
          const i = Number(sel.dataset.idx);
          const b = state.cta_buttons[i];
          const al = sel.value || 'center';
          if (!b) return;
          b.align = al;
          mutateGeneratedHtml((doc, restore) => {
            const a = findCtaAnchor(doc, restore, i, b.text);
            if (!a) return false;
            const tbl = a.closest('table');
            const outerCell = tbl?.parentElement?.closest('td');
            if (tbl) {
              tbl.setAttribute('align', al);
              setInlineCssProp(tbl, 'margin', al === 'center' ? '0 auto' : (al === 'right' ? '0 0 0 auto' : '0'));
            }
            if (outerCell) outerCell.setAttribute('align', al);
          });
        });
      });

      // Bind Heading Editor
      const hdInp = document.getElementById('bts-ed-heading');
      hdInp?.addEventListener('input', () => {
        const prev = state.heading;
        const next = hdInp.value;
        state.heading = next;
        mutateGeneratedHtml((doc, restore) => {
          const hEl = doc.querySelector('h1, h2')
            || Array.from(doc.querySelectorAll('td, div, p, span, strong')).find((el) => restore(el.textContent || '').replace(/\s+/g, ' ').trim() === prev);
          if (!hEl) return false;
          hEl.textContent = next;
        });
      });

      // Bind Paragraph Editors
      edPanel.querySelectorAll('.bts-ed-para').forEach((ta) => {
        ta.addEventListener('input', () => {
          const i = Number(ta.dataset.idx);
          const pObj = state.paragraphs[i];
          if (!pObj) return;
          const prev = pObj.text;
          const next = ta.value;
          pObj.text = next;
          mutateGeneratedHtml((doc, restore) => {
            const norm = (s) => restore(s || '').replace(/\s+/g, ' ').trim();
            const match = Array.from(doc.querySelectorAll('p')).find((el) => norm(el.textContent) === norm(prev))
              || Array.from(doc.querySelectorAll('td, div')).find((el) => !el.querySelector('table, p, div') && norm(el.textContent) === norm(prev));
            if (!match) return false;
            match.textContent = next;
          });
        });
      });

      // Bind Dynamic Value / Tracking Code Editors
      edPanel.querySelectorAll('.bts-ed-dyn').forEach((inp) => {
        inp.addEventListener('input', () => {
          const i = Number(inp.dataset.idx);
          const dv = state.dynamic_values[i];
          if (!dv) return;
          const prev = dv.value;
          const next = inp.value;
          if (!prev) return;
          dv.value = next;
          mutateGeneratedHtml((doc) => {
            let replaced = false;
            const walker = doc.createTreeWalker(doc.body || doc.documentElement, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              if (node.nodeValue && node.nodeValue.includes(prev)) {
                node.nodeValue = node.nodeValue.split(prev).join(next);
                replaced = true;
              }
            }
            return replaced;
          });
        });
      });
    };

    const getPulseCsrfToken = async (forceRefresh) => {
      if (!forceRefresh && window.API && window.API._csrfToken) return String(window.API._csrfToken);
      if (window.PulseBodyStudio || window.API) {
        try {
          const mr = await fetch('/api/auth/me', { credentials: 'same-origin' });
          const md = await mr.json().catch(() => ({}));
          if (md && md.csrf_token) {
            if (window.API && typeof window.API.setCsrfToken === 'function') window.API.setCsrfToken(String(md.csrf_token));
            return String(md.csrf_token);
          }
        } catch (_) {}
      }
      return '';
    };

    const btsPostJson = async (subPath, payload) => {
      const primaryBase = (window.PulseBodyStudio || window.API) ? '/api/ai' : '/api/jm/ai';
      const fallbackBase = primaryBase === '/api/ai' ? '/api/jm/ai' : '/api/ai';
      const doPost = async (u, csrfTok) => {
        const hdrs = { 'Content-Type': 'application/json' };
        if (csrfTok) hdrs['X-CSRF-Token'] = csrfTok;
        return fetch(u, {
          method: 'POST',
          credentials: 'same-origin',
          headers: hdrs,
          body: JSON.stringify(payload || {}),
        });
      };
      let tok = await getPulseCsrfToken(false);
      let url = primaryBase + subPath;
      let r = await doPost(url, tok);
      if (r.status === 403 && (window.PulseBodyStudio || window.API)) {
        tok = await getPulseCsrfToken(true);
        r = await doPost(url, tok);
      }
      if (r.status === 404 || r.status === 405) {
        url = fallbackBase + subPath;
        r = await doPost(url, tok);
      }
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.ok === false) {
        throw new Error(d.error || ('Request failed (HTTP ' + r.status + ')'));
      }
      return d;
    };

    const compressImageFileToDataUrl = (file) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed reading image file'));
      reader.onload = () => {
        const rawUrl = String(reader.result || '');
        if (!rawUrl.startsWith('data:image/')) {
          reject(new Error('Please choose a valid PNG, JPG, WebP, or GIF image'));
          return;
        }
        // Keep animated GIFs or already-small files (<450KB) untouched
        if (file.type === 'image/gif' || rawUrl.length < 600000) {
          resolve(rawUrl);
          return;
        }
        const img = new Image();
        img.onerror = () => resolve(rawUrl);
        img.onload = () => {
          const maxW = 1600;
          const maxH = 2600;
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (w > maxW) { h = Math.round(h * (maxW / w)); w = maxW; }
          if (h > maxH) { w = Math.round(w * (maxH / h)); h = maxH; }
          const cv = document.createElement('canvas');
          cv.width = Math.max(1, w);
          cv.height = Math.max(1, h);
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, cv.width, cv.height);
          ctx.drawImage(img, 0, 0, cv.width, cv.height);
          resolve(cv.toDataURL('image/jpeg', 0.88));
        };
        img.src = rawUrl;
      };
      reader.readAsDataURL(file);
    });

    const setSelectedUploadImg = (dataUrl, labelText) => {
      _uploadedImgDataUrl = dataUrl || '';
      _uploadedImgName = labelText || '';
      const thumb = document.getElementById('bts-img-thumb');
      const lbl = document.getElementById('bts-img-drop-lbl');
      const clr = document.getElementById('bts-img-clear');
      if (thumb) { thumb.src = _uploadedImgDataUrl; thumb.hidden = !_uploadedImgDataUrl; }
      if (lbl) lbl.textContent = _uploadedImgDataUrl ? ('✓ ' + (_uploadedImgName || 'Screenshot ready')) : '📤 Upload / Drop / Paste (Ctrl+V) Screenshot';
      if (clr) clr.hidden = !_uploadedImgDataUrl;
      _session.imgTelemetry = null;
      if (_uploadedImgDataUrl) {
        sampleImageTelemetry(_uploadedImgDataUrl).then((tel) => {
          _session.imgTelemetry = tel;
          if (_session.tab === 'img2html') renderOriginalImagePane();
        });
      }
      if (_session.tab === 'img2html') renderOriginalImagePane();
    };

    const setSelectedLogoImg = (dataUrl, labelText) => {
      _logoDataUrl = dataUrl || '';
      _logoName = labelText || '';
      const thumb = document.getElementById('bts-logo-thumb');
      const lbl = document.getElementById('bts-logo-drop-lbl');
      const clr = document.getElementById('bts-logo-clear');
      if (thumb) { thumb.src = _logoDataUrl; thumb.hidden = !_logoDataUrl; }
      if (lbl) lbl.textContent = _logoDataUrl ? ('✓ Logo: ' + (_logoName || 'ready')) : '🏷️ Upload Original Logo (optional)';
      if (clr) clr.hidden = !_logoDataUrl && !String(document.getElementById('bts-logo-url')?.value || '').trim();
    };

    const refreshCreativeImagesDropdown = () => {
      const sel = document.getElementById('bts-img-detected-sel');
      if (!sel) return;
      const html = srcTa.value || '';
      const found = [];
      const seen = new Set();
      const re = /<img[^>]*src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
      let m;
      while ((m = re.exec(html)) !== null) {
        const u = (m[1] || m[2] || m[3] || '').trim();
        if (!u || /^data:/i.test(u) || /\[open\]/i.test(u) || !/^https?:\/\//i.test(u)) continue;
        if (!seen.has(u)) { seen.add(u); found.push(u); }
      }
      if (!found.length) {
        sel.style.display = 'none';
        sel.innerHTML = '';
        return;
      }
      sel.style.display = '';
      sel.innerHTML = '<option value="">📎 Use image from creative (' + found.length + ')…</option>' +
        found.map((u, idx) => {
          const short = u.length > 46 ? u.slice(0, 22) + '…' + u.slice(-20) : u;
          return `<option value="${u.replace(/"/g, '&quot;')}">#${idx + 1} ${short.replace(/</g, '&lt;')}</option>`;
        }).join('');
    };

    const runDetectLanguage = async () => {
      const raw = (srcTa.value || '').trim();
      const pill = document.getElementById('bts-lang-detected');
      const btn = document.getElementById('bts-run-detect');
      if (!raw) {
        if (pill) pill.textContent = '🌐 Detected: — (empty)';
        return;
      }
      if (pill) pill.textContent = '🌐 Detecting language…';
      if (btn) btn.disabled = true;
      try {
        const res = await btsPostJson('/body/detect-translate', { action: 'detect', html: raw });
        const lang = res.detected_language || 'Unknown';
        if (pill) pill.textContent = `🌐 Detected: ${lang}`;
      } catch (e) {
        if (pill) pill.textContent = '🌐 Detect failed';
        statsEl.innerHTML = `<span class="bts-chip warn">${String(e.message || e).replace(/</g, '&lt;')}</span>`;
      } finally {
        if (btn) btn.disabled = false;
      }
    };

    const runTranslate = async () => {
      const raw = (srcTa.value || '').trim();
      if (!raw) {
        setResult('', '<span class="bts-chip warn">Paste or load an HTML creative in Source first</span>');
        return;
      }
      const selVal = document.getElementById('bts-lang-target')?.value || '';
      const targetLang = selVal === '__custom__'
        ? String(document.getElementById('bts-lang-custom')?.value || '').trim()
        : selVal;
      if (!targetLang) {
        document.getElementById('bts-lang-custom')?.focus();
        statsEl.innerHTML = '<span class="bts-chip warn">Type a target language first</span>';
        return;
      }
      const btn = document.getElementById('bts-run-translate');
      const prevTxt = btn ? btn.textContent : '';
      if (btn) { btn.disabled = true; btn.textContent = '🌐 Translating…'; }
      statsEl.innerHTML = `<span class="bts-chip">🤖 AI Agent translating creative to ${targetLang.replace(/</g, '&lt;')} (preserving HTML, CSS, links &amp; tags)…</span>`;
      try {
        const res = await btsPostJson('/body/detect-translate', {
          action: 'translate',
          html: raw,
          target_language: targetLang,
          tone: document.getElementById('bts-lang-tone')?.value || 'preserve',
          include_unsub: !!document.getElementById('bts-lang-unsub')?.checked,
        });
        const det = res.detected_language || 'Auto';
        const pill = document.getElementById('bts-lang-detected');
        if (pill) pill.textContent = `🌐 Detected: ${det}`;
        const chips = [
          `<span class="bts-chip ok">🌐 ${det.replace(/</g, '&lt;')} → ${targetLang.replace(/</g, '&lt;')}</span>`,
          res.slots_translated ? `<span class="bts-chip ok">✓ ${res.slots_translated}${res.total_slots ? '/' + res.total_slots : ''} text block(s) translated</span>` : '',
          res.model ? `<span class="bts-chip">🤖 ${String(res.model).replace(/</g, '&lt;')}</span>` : '',
          res.elapsed_ms ? `<span class="bts-chip">${(res.elapsed_ms / 1000).toFixed(1)}s</span>` : '',
        ].filter(Boolean).join('');
        setResult(res.html || '', chips);
        setOutView('desktop');
      } catch (e) {
        statsEl.innerHTML = `<span class="bts-chip warn">Translation error: ${String(e.message || e).replace(/</g, '&lt;')}</span>`;
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = prevTxt || '🌐 Translate Creative'; }
      }
    };

    const runImageToHtml = async () => {
      const urlVal = String(document.getElementById('bts-img-url')?.value || '').trim();
      const detUrl = String(document.getElementById('bts-img-detected-sel')?.value || '').trim();
      const useUrl = urlVal || detUrl;
      if (!_uploadedImgDataUrl && !useUrl) {
        statsEl.innerHTML = '<span class="bts-chip warn">Upload, drop, paste (Ctrl+V), or enter a screenshot URL first</span>';
        return;
      }
      const btn = document.getElementById('bts-run-img2html');
      const prevTxt = btn ? btn.textContent : '';
      if (btn) { btn.disabled = true; btn.textContent = '🤖 Analyzing & Building…'; }

      // Sample telemetry if not already sampled (e.g. direct URL)
      if (!_session.imgTelemetry) {
        _session.imgTelemetry = await sampleImageTelemetry(_uploadedImgDataUrl || useUrl);
      }

      // Live animated pipeline stages
      const liveStages = [
        { id: 'analyze', label: 'Image Analysis', status: 'run', detail: _session.imgTelemetry?.width ? `${_session.imgTelemetry.width}×${_session.imgTelemetry.height}px` : 'Inspecting' },
        { id: 'ocr', label: 'OCR & Layout', status: 'pending', detail: '' },
        { id: 'generate', label: 'Email HTML Build', status: 'pending', detail: '' },
        { id: 'optimize', label: 'CSS & Sanitize', status: 'pending', detail: '' },
        { id: 'validate', label: 'Compatibility', status: 'pending', detail: '' },
      ];
      renderPipelineStages(liveStages);
      if (_pipelineTimer) clearInterval(_pipelineTimer);
      let stageIdx = 0;
      _pipelineTimer = setInterval(() => {
        if (stageIdx < 2) {
          liveStages[stageIdx].status = 'done';
          stageIdx++;
          liveStages[stageIdx].status = 'run';
          renderPipelineStages(liveStages);
        }
      }, 3200);

      statsEl.innerHTML = '<span class="bts-chip">🤖 AI Vision analyzing layout, colors, OCR text &amp; CTA buttons → building responsive email HTML (10–25s)…</span>';
      try {
        const logoUrlVal = String(document.getElementById('bts-logo-url')?.value || '').trim();
        const res = await btsPostJson('/body/image-to-html', {
          image_data_url: _uploadedImgDataUrl || '',
          image_url: _uploadedImgDataUrl ? '' : useUrl,
          logo_data_url: _logoDataUrl || '',
          logo_url: _logoDataUrl ? '' : logoUrlVal,
          image_meta: _session.imgTelemetry || {},
          style: document.getElementById('bts-img-style')?.value || 'faithful_email',
          link_mode: document.getElementById('bts-img-link-mode')?.value || 'tracking',
          include_open_pixel: !!document.getElementById('bts-img-open-px')?.checked,
          source_html: srcTa.value || '',
          extra_instruction: String(document.getElementById('bts-img-note')?.value || '').trim(),
        });
        if (_pipelineTimer) { clearInterval(_pipelineTimer); _pipelineTimer = null; }
        _session.imgPipeline = res.pipeline_stages || null;
        if (_session.imgPipeline) renderPipelineStages(_session.imgPipeline);
        _session.imgValidation = res.validation || validateEmailHtmlClient(res.html || '');
        if (res.elements?.dimensions?.width && (!_session.imgTelemetry || !_session.imgTelemetry.width)) {
          _session.imgTelemetry = {
            ...(_session.imgTelemetry || {}),
            width: res.elements.dimensions.width,
            height: res.elements.dimensions.height,
            outer_bg: res.elements.outer_bg || '',
            palette: res.elements.palette || [],
          };
        }
        const ctaCnt = res.elements?.cta_buttons?.length || 0;
        const chips = [
          '<span class="bts-chip ok">✉️ Email-Ready HTML Generated</span>',
          res.detected_language && res.detected_language !== 'Unknown' ? `<span class="bts-chip">🌐 ${esc(res.detected_language)}</span>` : '',
          ctaCnt ? `<span class="bts-chip ok">🔘 ${ctaCnt} CTA Button${ctaCnt === 1 ? '' : 's'}</span>` : '',
          res.analysis?.sections_count ? `<span class="bts-chip">📐 ${res.analysis.sections_count} Sections</span>` : '',
          res.model ? `<span class="bts-chip">🤖 ${esc(res.model)}</span>` : '',
          res.elapsed_ms ? `<span class="bts-chip">${(res.elapsed_ms / 1000).toFixed(1)}s</span>` : '',
        ].filter(Boolean).join('');
        setResult(res.html || '', chips);
        renderCompatBar(_session.imgValidation);
        renderOriginalImagePane();
        const edState = buildEditableStateFromHtml(res.html || '', res.elements || {});
        renderEditableElementsPane(edState);
        setLeftView('elements');
        setOutView('desktop');
      } catch (e) {
        if (_pipelineTimer) { clearInterval(_pipelineTimer); _pipelineTimer = null; }
        renderPipelineStages(null);
        statsEl.innerHTML = `<span class="bts-chip warn">Image → HTML error: ${esc(e.message || e)}</span>`;
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = prevTxt || '🤖 Turn Image Into HTML'; }
      }
    };

    const switchTab = (tab) => {
      _session.tab = tab;
      ov.querySelectorAll('.bts-tab').forEach((b) => b.classList.toggle('is-on', b.dataset.btsTab === tab));
      document.getElementById('bts-bar-inliner').hidden = tab !== 'inliner';
      document.getElementById('bts-bar-hex').hidden = tab !== 'hex';
      document.getElementById('bts-bar-images').hidden = tab !== 'images';
      document.getElementById('bts-bar-img2html').hidden = tab !== 'img2html';
      document.getElementById('bts-bar-translate').hidden = tab !== 'translate';
      const cmpBtn = document.getElementById('bts-v-cmp');
      if (cmpBtn) cmpBtn.hidden = tab !== 'img2html';
      if (tab !== 'img2html' && _session.outView === 'compare') {
        setOutView('desktop');
      }
      if (tab === 'img2html') {
        refreshCreativeImagesDropdown();
        setLeftView(_session.imgElements ? _session.leftView : 'orig');
        renderCompatBar(_session.imgValidation);
      } else {
        setLeftView('src');
        if (compatBar) compatBar.hidden = true;
      }
      if (tab === 'translate' && srcTa.value.trim()) runDetectLanguage();
    };

    const runRemoveImages = () => {
      const raw = srcTa.value || '';
      if (!raw.trim()) {
        setResult('', '<span class="bts-chip warn">Paste HTML in Source first</span>');
        return;
      }
      const res = removeImagesHtml(raw, {
        keepOpenTracking: document.getElementById('bts-opt-keep-open')?.checked,
        keepPattern: '[open]',
        removeSvg: document.getElementById('bts-opt-rm-svg')?.checked,
        removeBgImages: document.getElementById('bts-opt-rm-bg')?.checked,
        cleanEmptyWrappers: document.getElementById('bts-opt-clean-wrap')?.checked,
      });
      const st = res.stats;
      const chips = [
        `<span class="bts-chip ok">🚫 ${st.imagesRemoved} image(s) removed</span>`,
        st.openPixelsKept ? `<span class="bts-chip ok">👁️ ${st.openPixelsKept} open tracking pixel kept</span>` : '<span class="bts-chip">0 open pixels found</span>',
        st.svgsRemoved ? `<span class="bts-chip">${st.svgsRemoved} &lt;svg&gt; removed</span>` : '',
        st.bgStripped ? `<span class="bts-chip">${st.bgStripped} CSS bg stripped</span>` : '',
        st.wrappersCleaned ? `<span class="bts-chip">${st.wrappersCleaned} empty wrapper(s) cleaned</span>` : '',
        `<span class="bts-chip">${fmtBytes(raw.length)} → ${fmtBytes(res.html.length)}</span>`,
      ].filter(Boolean).join('');
      setResult(res.html, chips);
    };

    const runInliner = () => {
      const raw = srcTa.value || '';
      if (!raw.trim()) {
        setResult('', '<span class="bts-chip warn">Paste HTML in Source first</span>');
        return;
      }
      const res = inlineCss(raw, {
        inlineBody: document.getElementById('bts-opt-body')?.checked,
        keepAtRules: document.getElementById('bts-opt-atrules')?.checked,
        stripClasses: document.getElementById('bts-opt-stripcls')?.checked,
      });
      const st = res.stats;
      const chips = [
        `<span class="bts-chip ok">✓ ${st.rulesMatched}/${st.rulesParsed} CSS rules inlined</span>`,
        `<span class="bts-chip">${st.elementsStyled} elements styled</span>`,
        `<span class="bts-chip">${st.stylesRemoved} &lt;style&gt; block(s) processed</span>`,
        st.tagsProtected ? `<span class="bts-chip ok">🛡️ ${st.tagsProtected} app tag(s) preserved</span>` : '',
        `<span class="bts-chip">${fmtBytes(raw.length)} → ${fmtBytes(res.html.length)}</span>`,
      ].filter(Boolean).join('');
      setResult(res.html, chips);
    };

    const runHexEncode = () => {
      const raw = srcTa.value || '';
      if (!raw.trim()) {
        setResult('', '<span class="bts-chip warn">Paste HTML in Source first</span>');
        return;
      }
      const res = hexEncodeHtml(raw, {
        encodeWhitespace: document.getElementById('bts-opt-ws')?.checked,
        protectAppTags: document.getElementById('bts-opt-tags')?.checked,
        encodeTitle: document.getElementById('bts-opt-title')?.checked,
      });
      const st = res.stats;
      const chips = [
        `<span class="bts-chip ok">🔐 ${st.charsEncoded.toLocaleString()} chars encoded to &amp;#xHEX;</span>`,
        `<span class="bts-chip">${st.htmlTagsSkipped} HTML tags untouched</span>`,
        st.tagsProtected ? `<span class="bts-chip ok">🛡️ ${st.tagsProtected} app tag(s) preserved</span>` : '',
        `<span class="bts-chip">${fmtBytes(raw.length)} → ${fmtBytes(res.html.length)}</span>`,
      ].filter(Boolean).join('');
      setResult(res.html, chips);
    };

    const runHexDecode = () => {
      const raw = srcTa.value || '';
      if (!raw.trim()) return;
      const res = hexDecodeHtml(raw);
      setResult(
        res.html,
        `<span class="bts-chip ok">🔓 Decoded ${res.decoded.toLocaleString()} hex/numeric entities back to readable text</span>`
      );
    };

    const pushStepUndo = () => {
      const cur = outTa.value || srcTa.value || '';
      if (_session.stepUndo.length && _session.stepUndo[_session.stepUndo.length - 1] === cur) return;
      _session.stepUndo.push(cur);
      if (_session.stepUndo.length > 25) _session.stepUndo.shift();
      _session.stepRedo = [];
      syncStepUndoUi();
    };
    const syncStepUndoUi = () => {
      const u = document.getElementById('bts-step-undo');
      const r = document.getElementById('bts-step-redo');
      if (u) {
        u.disabled = _session.stepUndo.length === 0;
        u.textContent = _session.stepUndo.length ? `↶ Undo (${_session.stepUndo.length})` : '↶ Undo';
      }
      if (r) r.disabled = _session.stepRedo.length === 0;
    };

    const updateLinter = (htmlStr) => {
      const lb = document.getElementById('bts-linter-bar');
      if (!lb) return;
      const badges = lintBodyHtml(htmlStr || outTa.value || srcTa.value || '');
      lb.innerHTML = badges.length
        ? '<span class="bts-chip" style="font-weight:700;">🔎 Linter (click to fix):</span>' + badges.join('')
        : '';
      lb.querySelectorAll('[data-bts-fix]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const base = outTa.value || srcTa.value || '';
          if (!base.trim()) return;
          pushStepUndo();
          const act = btn.dataset.btsFix;
          let next = base;
          let note = '';
          if (act === 'imgs') {
            const r0 = removeImagesHtml(base, { keepOpenTracking: true, removeSvg: true, stripBgUrls: true, cleanEmptyWrappers: true });
            next = r0.html;
            note = `Stripped ${r0.stats.imgsRemoved} promo image(s) (kept [open] pixel)`;
          } else if (act === 'inline') {
            const r1 = inlineCss(base, { inlineBody: true, keepAtRules: false, stripClasses: false });
            next = r1.html;
            note = `Inlined CSS on ${r1.stats.elementsStyled} element(s)`;
          } else if (act === 'spam') {
            next = cleanSpamWordsHtml(base);
            note = 'Cleaned detected spam trigger phrases';
          } else if (act === 'open') {
            next = base + '\n<img src="https://[redirect]/[open]" width="1" height="1" alt="" />';
            note = 'Appended [redirect]/[open] pixel';
          } else if (act === 'unsub') {
            next = base + '\n<p style="font-size:11px;color:#64748b;text-align:center;margin-top:16px;"><a href="https://[redirect]/[unsub]" style="color:#64748b;">Unsubscribe</a></p>';
            note = 'Added [redirect]/[unsub] link';
          } else if (act === 'links') {
            next = base.replace(/\bhref\s*=\s*(["'])(https?:\/\/[^"']+)\1/gi, (full, q, url) => {
              if (/\[redirect\]|\[url\]|\[unsub\]|\[optout\]/i.test(url)) return full;
              return `href=${q}https://[redirect]/[url]${q}`;
            });
            note = 'Wrapped raw external links with https://[redirect]/[url]';
          } else if (act === 'script') {
            next = base.replace(/<script\b[\s\S]*?<\/script>/gi, '');
            note = 'Stripped <script> tag(s)';
          }
          setResult(next, `<span class="bts-chip ok">✓ ${esc(note)}</span>`);
          updateLinter(next);
          notify(note, 'ok');
        });
      });
    };

    const runFullPipeline = () => {
      const raw = srcTa.value || '';
      if (!raw.trim()) {
        setResult('', '<span class="bts-chip warn">Paste HTML in Source first</span>');
        return;
      }
      const r0 = removeImagesHtml(raw, {
        keepOpenTracking: document.getElementById('bts-opt-keep-open')?.checked !== false,
        removeSvg: document.getElementById('bts-opt-rm-svg')?.checked !== false,
        stripBgUrls: document.getElementById('bts-opt-rm-bg')?.checked !== false,
        cleanEmptyWrappers: document.getElementById('bts-opt-clean-wrap')?.checked !== false,
      });
      const r1 = inlineCss(r0.html, {
        inlineBody: document.getElementById('bts-opt-body')?.checked !== false,
        keepAtRules: document.getElementById('bts-opt-atrules')?.checked,
        stripClasses: document.getElementById('bts-opt-stripcls')?.checked,
      });
      const r2 = hexEncodeHtml(r1.html, {
        encodeWhitespace: document.getElementById('bts-opt-ws')?.checked !== false,
        protectAppTags: document.getElementById('bts-opt-tags')?.checked !== false,
        encodeTitle: document.getElementById('bts-opt-title')?.checked !== false,
      });
      const chips = [
        `<span class="bts-chip ok">🚀 Full Pipeline: Stripped ${r0.stats.imgsRemoved} img(s) (kept ${r0.stats.openPixelsKept} open px) → Inlined ${r1.stats.elementsStyled} els → Hex Encoded ${r2.stats.charsEncoded.toLocaleString()} chars</span>`,
        r2.stats.tagsProtected ? `<span class="bts-chip ok">🛡️ ${r2.stats.tagsProtected} app tag(s) preserved</span>` : '',
        `<span class="bts-chip">${fmtBytes(raw.length)} → ${fmtBytes(r2.html.length)}</span>`,
      ].filter(Boolean).join('');
      switchTab('hex');
      setResult(r2.html, chips);
      updateLinter(r2.html);
    };

    const runBothPipeline = () => {
      const raw = srcTa.value || '';
      if (!raw.trim()) {
        setResult('', '<span class="bts-chip warn">Paste HTML in Source first</span>');
        return;
      }
      const r1 = inlineCss(raw, {
        inlineBody: document.getElementById('bts-opt-body')?.checked,
        keepAtRules: document.getElementById('bts-opt-atrules')?.checked,
        stripClasses: document.getElementById('bts-opt-stripcls')?.checked,
      });
      const r2 = hexEncodeHtml(r1.html, {
        encodeWhitespace: document.getElementById('bts-opt-ws')?.checked,
        protectAppTags: document.getElementById('bts-opt-tags')?.checked,
        encodeTitle: document.getElementById('bts-opt-title')?.checked,
      });
      const chips = [
        `<span class="bts-chip ok">⚡ Pipeline Complete: CSS Inlined (${r1.stats.elementsStyled} els) → Hex Encoded (${r2.stats.charsEncoded.toLocaleString()} chars)</span>`,
        r2.stats.tagsProtected ? `<span class="bts-chip ok">🛡️ ${r2.stats.tagsProtected} app tag(s) preserved</span>` : '',
        `<span class="bts-chip">${fmtBytes(raw.length)} → ${fmtBytes(r2.html.length)}</span>`,
      ].filter(Boolean).join('');
      switchTab('hex');
      setResult(r2.html, chips);
    };

    // Bind events
    ov.querySelectorAll('.bts-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchTab(btn.dataset.btsTab);
        if (srcTa.value.trim()) {
          if (_session.tab === 'inliner') runInliner();
          else if (_session.tab === 'hex') runHexEncode();
          else if (_session.tab === 'images') runRemoveImages();
        }
      });
    });

    document.getElementById('bts-run-inline').addEventListener('click', runInliner);
    document.getElementById('bts-run-hex').addEventListener('click', runHexEncode);
    document.getElementById('bts-run-unhex').addEventListener('click', runHexDecode);
    document.getElementById('bts-run-rmimg').addEventListener('click', runRemoveImages);
    document.getElementById('bts-full-pipeline-btn')?.addEventListener('click', runFullPipeline);
    document.getElementById('bts-both-btn').addEventListener('click', runBothPipeline);
    srcTa.addEventListener('input', () => updateLinter(srcTa.value));
    updateLinter(srcTa.value);
    if (opts && opts.autoRunPipeline && srcTa.value.trim()) {
      setTimeout(() => runFullPipeline(), 30);
    }

    document.getElementById('bts-send-to-hex').addEventListener('click', () => {
      if (!outTa.value.trim()) runInliner();
      srcTa.value = outTa.value;
      switchTab('hex');
      runHexEncode();
    });
    document.getElementById('bts-img-to-inline').addEventListener('click', () => {
      if (!outTa.value.trim()) runRemoveImages();
      srcTa.value = outTa.value;
      switchTab('inliner');
      runInliner();
    });
    document.getElementById('bts-img-to-hex').addEventListener('click', () => {
      if (!outTa.value.trim()) runRemoveImages();
      srcTa.value = outTa.value;
      switchTab('hex');
      runHexEncode();
    });

    // Image -> HTML bindings (file picker, drag-drop, Ctrl+V paste, creative img pick)
    const imgFileEl = document.getElementById('bts-img-file');
    const imgDropEl = document.getElementById('bts-img-drop');
    const handleImgFile = async (file) => {
      if (!file) return;
      try {
        const du = await compressImageFileToDataUrl(file);
        setSelectedUploadImg(du, file.name || 'pasted-image');
        const urlEl = document.getElementById('bts-img-url');
        if (urlEl) urlEl.value = '';
      } catch (err) {
        statsEl.innerHTML = `<span class="bts-chip warn">${String(err.message || err).replace(/</g, '&lt;')}</span>`;
      }
    };
    imgFileEl?.addEventListener('change', () => {
      const f = imgFileEl.files && imgFileEl.files[0];
      if (f) handleImgFile(f);
    });
    imgDropEl?.addEventListener('dragover', (e) => { e.preventDefault(); imgDropEl.classList.add('is-drag'); });
    imgDropEl?.addEventListener('dragleave', () => imgDropEl.classList.remove('is-drag'));
    imgDropEl?.addEventListener('drop', (e) => {
      e.preventDefault();
      imgDropEl.classList.remove('is-drag');
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleImgFile(f);
    });
    document.getElementById('bts-img-clear')?.addEventListener('click', () => {
      setSelectedUploadImg('', '');
      if (imgFileEl) imgFileEl.value = '';
    });
    document.getElementById('bts-img-detected-sel')?.addEventListener('change', (e) => {
      const v = String(e.target.value || '').trim();
      const urlEl = document.getElementById('bts-img-url');
      if (v && urlEl) {
        urlEl.value = v;
        setSelectedUploadImg('', '');
        renderOriginalImagePane();
      }
    });
    document.getElementById('bts-img-url')?.addEventListener('input', () => {
      if (!_uploadedImgDataUrl) renderOriginalImagePane();
    });
    // Optional Logo Asset bindings
    document.getElementById('bts-logo-toggle')?.addEventListener('click', () => {
      const row = document.getElementById('bts-logo-row');
      if (row) row.hidden = !row.hidden;
    });
    const logoFileEl = document.getElementById('bts-logo-file');
    logoFileEl?.addEventListener('change', async () => {
      const f = logoFileEl.files && logoFileEl.files[0];
      if (!f) return;
      try {
        const du = await compressImageFileToDataUrl(f);
        setSelectedLogoImg(du, f.name || 'logo');
        const lu = document.getElementById('bts-logo-url');
        if (lu) lu.value = '';
      } catch (err) {
        statsEl.innerHTML = `<span class="bts-chip warn">${esc(err.message || err)}</span>`;
      }
    });
    document.getElementById('bts-logo-url')?.addEventListener('input', (e) => {
      const hasVal = Boolean(String(e.target.value || '').trim());
      if (hasVal) { _logoDataUrl = ''; _logoName = ''; }
      const clr = document.getElementById('bts-logo-clear');
      if (clr) clr.hidden = !hasVal && !_logoDataUrl;
    });
    document.getElementById('bts-logo-clear')?.addEventListener('click', () => {
      setSelectedLogoImg('', '');
      if (logoFileEl) logoFileEl.value = '';
      const lu = document.getElementById('bts-logo-url');
      if (lu) lu.value = '';
    });

    // Left pane sub-view switchers (Original Image / Editable Elements / Source HTML)
    document.getElementById('bts-lv-orig')?.addEventListener('click', () => setLeftView('orig'));
    document.getElementById('bts-lv-ed')?.addEventListener('click', () => {
      if (!_session.imgElements && (outTa.value || '').trim()) {
        renderEditableElementsPane(buildEditableStateFromHtml(outTa.value, {}));
      }
      setLeftView('elements');
    });
    document.getElementById('bts-lv-src')?.addEventListener('click', () => setLeftView('src'));

    // Live Code Editor input -> sync preview, size, linter & email compatibility score
    outTa.addEventListener('input', () => {
      const cur = outTa.value || '';
      _session.lastOut = cur;
      outSize.textContent = fmtBytes(cur.length);
      updateLinter(cur);
      if (_session.tab === 'img2html') {
        _session.imgValidation = validateEmailHtmlClient(cur);
        renderCompatBar(_session.imgValidation);
      }
      refreshPreviewIframes(cur);
    });

    const onModalPaste = (e) => {
      if (ov.hidden || _session.tab !== 'img2html') return;
      const items = (e.clipboardData && e.clipboardData.items) || [];
      for (const it of items) {
        if (it.type && it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) {
            e.preventDefault();
            handleImgFile(f);
            break;
          }
        }
      }
    };
    document.addEventListener('paste', onModalPaste);
    _session._cleanupPaste = () => {
      document.removeEventListener('paste', onModalPaste);
      if (_pipelineTimer) { clearInterval(_pipelineTimer); _pipelineTimer = null; }
    };

    document.getElementById('bts-run-img2html')?.addEventListener('click', runImageToHtml);
    document.getElementById('bts-img2html-to-trans')?.addEventListener('click', () => {
      if (!outTa.value.trim()) return;
      srcTa.value = outTa.value;
      const curInSize = document.getElementById('bts-in-size');
      if (curInSize) curInSize.textContent = fmtBytes(srcTa.value.length);
      switchTab('translate');
    });
    document.getElementById('bts-img2html-to-hex')?.addEventListener('click', () => {
      if (!outTa.value.trim()) return;
      srcTa.value = outTa.value;
      switchTab('hex');
      runHexEncode();
    });

    // Translate bindings
    document.getElementById('bts-run-detect')?.addEventListener('click', runDetectLanguage);
    document.getElementById('bts-run-translate')?.addEventListener('click', runTranslate);
    document.getElementById('bts-lang-target')?.addEventListener('change', (e) => {
      const cust = document.getElementById('bts-lang-custom');
      if (!cust) return;
      const isCust = e.target.value === '__custom__';
      cust.style.display = isCust ? '' : 'none';
      if (isCust) cust.focus();
    });
    document.getElementById('bts-trans-to-inline')?.addEventListener('click', () => {
      if (!outTa.value.trim()) return;
      srcTa.value = outTa.value;
      switchTab('inliner');
      runInliner();
    });
    document.getElementById('bts-trans-to-hex')?.addEventListener('click', () => {
      if (!outTa.value.trim()) return;
      srcTa.value = outTa.value;
      switchTab('hex');
      runHexEncode();
    });

    ['bts-opt-body', 'bts-opt-atrules', 'bts-opt-stripcls'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', runInliner);
    });
    ['bts-opt-ws', 'bts-opt-tags', 'bts-opt-title'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', runHexEncode);
    });
    ['bts-opt-keep-open', 'bts-opt-rm-svg', 'bts-opt-rm-bg', 'bts-opt-clean-wrap'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', runRemoveImages);
    });

    document.getElementById('bts-v-code').addEventListener('click', () => setOutView('code'));
    document.getElementById('bts-v-desk').addEventListener('click', () => setOutView('desktop'));
    document.getElementById('bts-v-mob').addEventListener('click', () => setOutView('mobile'));
    document.getElementById('bts-v-cmp')?.addEventListener('click', () => setOutView('compare'));

    document.getElementById('bts-reload-src').addEventListener('click', () => {
      srcTa.value = String(_session.getHtml() || '');
      const curInSize = document.getElementById('bts-in-size');
      if (curInSize) curInSize.textContent = fmtBytes(srcTa.value.length);
      if (_session.tab === 'inliner') runInliner();
      else if (_session.tab === 'hex') runHexEncode();
      else if (_session.tab === 'images') runRemoveImages();
      else if (_session.tab === 'img2html') refreshCreativeImagesDropdown();
      else if (_session.tab === 'translate') runDetectLanguage();
    });

    document.getElementById('bts-copy-btn').addEventListener('click', async () => {
      const val = outTa.value || '';
      if (!val) { notify('Nothing to copy yet', 'err'); return; }
      try {
        await navigator.clipboard.writeText(val);
        notify('Copied email HTML to clipboard', 'ok');
      } catch (_e) {
        outTa.select();
        document.execCommand('copy');
        notify('Copied email HTML', 'ok');
      }
    });

    document.getElementById('bts-download-btn')?.addEventListener('click', () => {
      const val = outTa.value || '';
      if (!val.trim()) {
        notify('Generate or transform HTML first before downloading', 'err');
        return;
      }
      try {
        const baseName = (_uploadedImgName || 'email-creative').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48) || 'email-creative';
        const blob = new Blob([val], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${baseName}.html`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        notify(`Downloaded ${baseName}.html`, 'ok');
      } catch (err) {
        notify('Download failed: ' + (err?.message || err), 'err');
      }
    });

    document.getElementById('bts-apply-btn').addEventListener('click', () => {
      const val = outTa.value || '';
      if (!val.trim()) {
        notify('Nothing to apply yet', 'err');
        return;
      }
      _undoStack[_session.undoKey] = String(_session.getHtml() || '');
      _session.onApply(val, { tab: _session.tab });
      const _applyMsgs = {
        inliner: 'Applied CSS-Inlined HTML to Email Body',
        hex: 'Applied Hex-Encoded HTML to Email Body',
        images: 'Removed images (open tracking pixel preserved) & applied to Email Body',
        img2html: 'Applied AI Image → HTML text to Email Body',
        translate: 'Applied Translated HTML to Email Body',
      };
      notify(_applyMsgs[_session.tab] || 'Applied HTML to Email Body', 'ok');
      close();
    });

    document.getElementById('bts-undo-btn').addEventListener('click', () => {
      const prev = _undoStack[_session.undoKey];
      if (prev === undefined) return;
      _session.onApply(prev, { undo: true });
      srcTa.value = prev;
      notify('Restored previous Email Body HTML', 'ok');
      close();
    });

    document.getElementById('bts-close-x').addEventListener('click', close);
    document.getElementById('bts-cancel-btn').addEventListener('click', close);


    // ── BTS v2 Bindings (Presets, Prefs, Find/Replace, Dark Inbox, Step Undo/Redo, Companions) ──
    const prefIds = ['bts-opt-body', 'bts-opt-atrules', 'bts-opt-stripcls', 'bts-opt-ws', 'bts-opt-tags', 'bts-opt-title', 'bts-opt-keep-open', 'bts-opt-rm-svg', 'bts-opt-rm-bg', 'bts-opt-clean-wrap'];
    const savedPrefs = loadPrefs();
    prefIds.forEach((pid) => {
      const el = document.getElementById(pid);
      if (!el) return;
      if (typeof savedPrefs[pid] === 'boolean') el.checked = savedPrefs[pid];
      el.addEventListener('change', () => {
        const cur = loadPrefs();
        cur[pid] = !!el.checked;
        savePrefs(cur);
      });
    });

    document.getElementById('bts-preset-run')?.addEventListener('click', () => {
      const sel = document.getElementById('bts-preset-sel');
      const key = sel ? sel.value : 'telia';
      const base = srcTa.value || '';
      if (!base.trim()) { notify('Paste HTML in Source first', 'err'); return; }
      pushStepUndo();
      const res = runPresetOnHtml(key, base);
      setResult(res.html, `<span class="bts-chip ok">⭐ ${esc(res.preset.name.split(' (')[0])}: ${esc(res.notes.join(' → '))}</span><span class="bts-chip">${fmtBytes(base.length)} → ${fmtBytes(res.html.length)}</span>`);
      updateLinter(res.html);
      notify(`Ran preset: ${res.preset.name.split(' (')[0]}`, 'ok');
    });

    document.getElementById('bts-preset-save')?.addEventListener('click', () => {
      const name = prompt('Save a custom pipeline preset name:', 'My Custom Preset');
      if (!name || !name.trim()) return;
      const stripImg = confirm('Include Step 1: Strip non-tracking images (keeps [open] pixel)?');
      const inlineCssFlag = confirm('Include Step 2: Inline CSS (<style> rules)?');
      const cleanSpam = confirm('Include Step 3: Clean Spam Trigger words?');
      const hexEncode = confirm('Include Step 4: Hex Encode visible text?');
      const key = saveCustomPreset(name.trim(), { stripImg, inlineCss: inlineCssFlag, cleanSpam, hexEncode });
      const sel = document.getElementById('bts-preset-sel');
      if (sel) {
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = '⭐ ' + name.trim();
        opt.selected = true;
        sel.appendChild(opt);
      }
      notify(`Saved preset "${name.trim()}"`, 'ok');
    });

    document.getElementById('bts-step-undo')?.addEventListener('click', () => {
      if (!_session.stepUndo.length) return;
      _session.stepRedo.push(outTa.value || '');
      const prev = _session.stepUndo.pop();
      setResult(prev, '<span class="bts-chip">↶ Undid last step</span>');
      updateLinter(prev);
      syncStepUndoUi();
    });
    document.getElementById('bts-step-redo')?.addEventListener('click', () => {
      if (!_session.stepRedo.length) return;
      _session.stepUndo.push(outTa.value || '');
      const nxt = _session.stepRedo.pop();
      setResult(nxt, '<span class="bts-chip">↷ Redid step</span>');
      updateLinter(nxt);
      syncStepUndoUi();
    });

    const findBar = document.getElementById('bts-find-bar');
    const findQ = document.getElementById('bts-find-q');
    const findR = document.getElementById('bts-find-r');
    const findMsg = document.getElementById('bts-find-msg');
    document.getElementById('bts-find-toggle')?.addEventListener('click', () => {
      if (!findBar) return;
      findBar.hidden = !findBar.hidden;
      if (!findBar.hidden && findQ) findQ.focus();
    });
    document.getElementById('bts-find-close')?.addEventListener('click', () => { if (findBar) findBar.hidden = true; });
    document.getElementById('bts-find-apply')?.addEventListener('click', () => {
      const q = findQ ? findQ.value : '';
      const r = findR ? findR.value : '';
      if (!q) return;
      const base = outTa.value || srcTa.value || '';
      const cnt = base.split(q).length - 1;
      if (!cnt) { if (findMsg) findMsg.textContent = '0 matches'; return; }
      pushStepUndo();
      const replaced = base.split(q).join(r);
      setResult(replaced, `<span class="bts-chip ok">🔎 Replaced ${cnt} occurrence(s)</span>`);
      updateLinter(replaced);
      if (findMsg) findMsg.textContent = `Replaced ${cnt}×`;
    });

    const darkMailBtn = document.getElementById('bts-v-darkmail');
    if (darkMailBtn) {
      darkMailBtn.addEventListener('click', () => {
        _session.darkMail = !_session.darkMail;
        darkMailBtn.classList.toggle('is-on', _session.darkMail);
        darkMailBtn.textContent = _session.darkMail ? '☀️ Light Inbox' : '🌙 Dark Inbox';
        if (prevFrame) prevFrame.classList.toggle('is-dark-mail', _session.darkMail);
        if (cmpFrame) cmpFrame.classList.toggle('is-dark-mail', _session.darkMail);
        if (_session.outView === 'code') document.getElementById('bts-v-desk')?.click();
      });
    }

    document.getElementById('bts-comp-etm')?.addEventListener('click', () => { close(); _session.tools.emailTools?.(); });
    document.getElementById('bts-comp-tpl')?.addEventListener('click', () => { close(); _session.tools.template?.(); });
    document.getElementById('bts-comp-links')?.addEventListener('click', () => { close(); _session.tools.links?.(); });
    document.getElementById('bts-comp-h2i')?.addEventListener('click', () => { close(); _session.tools.html2img?.(); });

    ov.hidden = false;

    if (initialTab === 'img2html') {
      refreshCreativeImagesDropdown();
    } else if (initialTab === 'translate') {
      if (srcHtml.trim()) runDetectLanguage();
    } else if (srcHtml.trim()) {
      if (initialTab === 'inliner') runInliner();
      else if (initialTab === 'hex') runHexEncode();
      else if (initialTab === 'images') runRemoveImages();
    }
  }

  window.BodyTransformStudio = {
    open,
    close,
    inlineCss,
    hexEncodeHtml,
    hexDecodeHtml,
    removeImagesHtml,
    cleanSpamWordsHtml,
    lintSummary,
    getSavedPresets,
    runPreset,
    runPresetOnHtml,
  };
})();
