// Captures self-contained live HTML + CSS snapshots (desktop & mobile) and computes
// compact, model- and human-readable HTML, CSS, element, and rule diffs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256, unifiedDiff } from './patches.mjs';

const DETECT = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'detect.js'), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_CACHED_ASSET_BYTES = 2_000_000;

const EXT_FROM_MIME = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/avif': '.avif',
  'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/x-icon': '.ico', 'image/vnd.microsoft.icon': '.ico',
  'font/woff2': '.woff2', 'font/woff': '.woff', 'font/ttf': '.ttf', 'font/otf': '.otf',
  'application/font-woff2': '.woff2', 'application/font-woff': '.woff',
};

const KEYS = { Escape: 27, Enter: 13, Tab: 9, ArrowDown: 40, ArrowUp: 38 };

async function runSteps(tab, steps) {
  for (const step of (steps || '').split(';').map((s) => s.trim()).filter(Boolean)) {
    const [, verb, arg] = step.match(/^(\w+):([\s\S]*)$/) || [];
    if (verb === 'wait') { await sleep(+arg); continue; }
    if (verb === 'press') {
      for (const type of ['keyDown', 'keyUp']) {
        await tab.send('Input.dispatchKeyEvent', { type, key: arg, code: arg, windowsVirtualKeyCode: KEYS[arg] || 0 });
      }
      await sleep(250);
      continue;
    }
    if (!['click', 'text', 'hover', 'type', 'nth'].includes(verb)) throw new Error(`Unknown step "${step}"`);
    const cut = ['type', 'nth'].includes(verb) ? arg.lastIndexOf('=') : arg.length;
    const target = arg.slice(0, cut);
    const find = verb === 'text'
      ? `[...document.querySelectorAll('a,button,[role=button],[role=link],[role=tab],summary,label')].filter(e=>e.getClientRects().length&&(e.innerText||e.getAttribute('aria-label')||'').trim()===${JSON.stringify(target)}).pop()`
      : verb === 'nth'
        ? `[...document.querySelectorAll(${JSON.stringify(target)})].filter(e=>e.getClientRects().length)[${+arg.slice(cut + 1)}]`
        : `document.querySelector(${JSON.stringify(target)})`;
    const at = await tab.eval(`(()=>{const e=${find};if(!e)return null;e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    if (!at) throw new Error(`Step "${step}" matched nothing on the page`);
    await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    if (verb !== 'hover') {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await tab.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
      }
    }
    if (verb === 'type') await tab.send('Input.insertText', { text: arg.slice(cut + 1) });
    await sleep(350);
  }
}

// Browser-side extractor: builds a self-contained HTML snapshot, pretty HTML for diffing,
// normalized CSS text, and visible element visual signatures for DOM/style diffing.
const EXTRACT_SCRIPT = `(() => {
  const origin = location.origin;
  const baseHref = location.href;
  const assetUrls = new Set();

  const resolveUrl = (raw, base = baseHref) => {
    if (!raw) return raw;
    const trimmed = raw.trim();
    if (!trimmed || /^(data:|blob:|javascript:|mailto:|tel:|#)/i.test(trimmed)) return trimmed;
    try {
      const u = new URL(trimmed, base).href;
      if (u.startsWith(origin + '/') || u === origin) assetUrls.add(u);
      return u;
    } catch {
      return trimmed;
    }
  };

  const rewriteCssUrls = (cssText, sheetHref) => {
    const base = sheetHref || baseHref;
    return cssText.replace(/url\\(\\s*(['"]?)([^)'"]+)\\1\\s*\\)/gi, (m, q, val) => {
      const resolved = resolveUrl(val, base);
      return 'url("' + resolved.replace(/"/g, '\\\\"') + '")';
    });
  };

  const rewriteSrcset = (val) => {
    return val.split(',').map((part) => {
      const p = part.trim();
      if (!p) return '';
      const bits = p.split(/\\s+/);
      bits[0] = resolveUrl(bits[0]);
      return bits.join(' ');
    }).filter(Boolean).join(', ');
  };

  // 1. Collect all accessible stylesheets via cssRules (captures Vite HMR, CSS-in-JS, and external same-origin CSS)
  const inlinedCssBlocks = [];
  const externalLinks = [];
  const serializeRules = (ruleList, sheetHref) => {
    const out = [];
    for (const r of ruleList) {
      if (r.type === 3 && r.styleSheet) { // @import
        try {
          out.push(serializeRules(r.styleSheet.cssRules, r.styleSheet.href || sheetHref));
          continue;
        } catch {}
      }
      out.push(rewriteCssUrls(r.cssText, sheetHref));
    }
    return out.join('\\n');
  };

  for (const sheet of [...document.styleSheets]) {
    if (sheet.ownerNode && sheet.ownerNode.id === '__unslop_bar') continue;
    try {
      const rules = sheet.cssRules;
      const css = serializeRules(rules, sheet.href);
      if (css.trim()) inlinedCssBlocks.push(css);
    } catch {
      if (sheet.href) externalLinks.push(sheet.href);
    }
  }

  // 2. Sync live form states and canvas snapshots before cloning
  const liveCanvases = [...document.querySelectorAll('canvas')];
  const canvasData = liveCanvases.map((c) => {
    try { return c.width && c.height ? c.toDataURL('image/png') : ''; } catch { return ''; }
  });

  const liveInputs = [...document.querySelectorAll('input, textarea, select')];
  const bodyClone = document.body.cloneNode(true);
  const cloneInputs = [...bodyClone.querySelectorAll('input, textarea, select')];
  for (let i = 0; i < liveInputs.length && i < cloneInputs.length; i++) {
    const src = liveInputs[i], dst = cloneInputs[i];
    if (src.tagName === 'INPUT') {
      if (src.type === 'checkbox' || src.type === 'radio') {
        if (src.checked) dst.setAttribute('checked', ''); else dst.removeAttribute('checked');
      } else {
        dst.setAttribute('value', src.value);
      }
    } else if (src.tagName === 'TEXTAREA') {
      dst.textContent = src.value;
    } else if (src.tagName === 'SELECT') {
      const sOpts = [...src.options], dOpts = [...dst.options];
      for (let j = 0; j < sOpts.length && j < dOpts.length; j++) {
        if (sOpts[j].selected) dOpts[j].setAttribute('selected', ''); else dOpts[j].removeAttribute('selected');
      }
    }
  }

  const cloneCanvases = [...bodyClone.querySelectorAll('canvas')];
  for (let i = 0; i < cloneCanvases.length && i < canvasData.length; i++) {
    if (!canvasData[i]) continue;
    const img = document.createElement('img');
    img.src = canvasData[i];
    const c = cloneCanvases[i];
    if (c.className) img.className = c.className;
    if (c.getAttribute('style')) img.setAttribute('style', c.getAttribute('style'));
    img.style.width = (c.offsetWidth || c.width) + 'px';
    img.style.height = (c.offsetHeight || c.height) + 'px';
    c.replaceWith(img);
  }

  // Remove scripts, styles (already captured via cssRules), and transient unslop helpers
  for (const el of bodyClone.querySelectorAll('script, noscript, style, link[rel="stylesheet"], link[rel="modulepreload"]')) {
    el.remove();
  }

  // Rewrite asset URLs inside body clone
  for (const el of bodyClone.querySelectorAll('*')) {
    for (const attr of [...el.attributes]) {
      if (attr.name.startsWith('data-unslop')) { el.removeAttribute(attr.name); continue; }
      if (/^on[a-z]+$/i.test(attr.name)) { el.removeAttribute(attr.name); continue; }
    }
    if (el.hasAttribute('src') && el.tagName !== 'IFRAME') el.setAttribute('src', resolveUrl(el.getAttribute('src')));
    if (el.hasAttribute('poster')) el.setAttribute('poster', resolveUrl(el.getAttribute('poster')));
    if (el.hasAttribute('srcset')) el.setAttribute('srcset', rewriteSrcset(el.getAttribute('srcset')));
    if ((el.tagName === 'image' || el.tagName === 'use') && el.hasAttribute('href')) el.setAttribute('href', resolveUrl(el.getAttribute('href')));
    if (el.hasAttribute('style') && /url\\(/i.test(el.getAttribute('style'))) {
      el.setAttribute('style', rewriteCssUrls(el.getAttribute('style'), baseHref));
    }
  }

  const escapeAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const htmlAttrs = [...document.documentElement.attributes]
    .filter((a) => !a.name.startsWith('data-unslop'))
    .map((a) => a.name + '="' + escapeAttr(a.value) + '"').join(' ');
  const bodyAttrs = [...document.body.attributes]
    .filter((a) => !a.name.startsWith('data-unslop'))
    .map((a) => a.name + '="' + escapeAttr(a.value) + '"').join(' ');

  const fullCss = inlinedCssBlocks.join('\\n');
  const headParts = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>' + (document.title || '').replace(/</g, '&lt;') + '</title>',
    ...externalLinks.map((h) => '<link rel="stylesheet" href="' + escapeAttr(h) + '">'),
    fullCss ? '<style data-unslop-css>\\n' + fullCss.replace(/<\\/style/gi, '<\\\\/style') + '\\n</style>' : '',
  ].filter(Boolean).join('\\n');

  const rawHtml = '<!doctype html>\\n<html' + (htmlAttrs ? ' ' + htmlAttrs : '') + '>\\n<head>\\n' + headParts + '\\n</head>\\n<body' + (bodyAttrs ? ' ' + bodyAttrs : '') + '>\\n' + bodyClone.innerHTML + '\\n</body>\\n</html>\\n';

  // 3. Pretty-print canonical body HTML for clean, compact model & human diffs
  const VOID = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
  const formatAttrVal = (name, val) => {
    if (val.startsWith('data:') && val.length > 90) return val.slice(0, 40) + '...[' + Math.round(val.length / 1024) + 'KB]';
    if (name === 'd' && val.length > 100) return val.slice(0, 60) + '...[' + val.length + ' chars]';
    return val;
  };
  const prettyNode = (node, depth = 0) => {
    const pad = '  '.repeat(depth);
    if (node.nodeType === 3) {
      const t = node.textContent.replace(/\\s+/g, ' ').trim();
      return t ? pad + t : '';
    }
    if (node.nodeType !== 1) return '';
    const tag = node.tagName.toLowerCase();
    const attrs = [...node.attributes]
      .filter((a) => !a.name.startsWith('data-unslop'))
      .map((a) => {
        const v = formatAttrVal(a.name, a.value);
        return v === '' && ['disabled','checked','selected','readonly','required','open','hidden'].includes(a.name)
          ? a.name
          : a.name + '="' + escapeAttr(v) + '"';
      });
    const open = '<' + tag + (attrs.length ? ' ' + attrs.join(' ') : '') + '>';
    if (VOID.has(tag)) return pad + open;
    const children = [...node.childNodes].filter((c) => c.nodeType === 1 || (c.nodeType === 3 && c.textContent.trim()));
    if (!children.length) return pad + open + '</' + tag + '>';
    if (children.length === 1 && children[0].nodeType === 3) {
      const t = children[0].textContent.replace(/\\s+/g, ' ').trim();
      if (t.length <= 120) return pad + open + t + '</' + tag + '>';
    }
    const inner = children.map((c) => prettyNode(c, depth + 1)).filter(Boolean);
    return pad + open + '\\n' + inner.join('\\n') + '\\n' + pad + '</' + tag + '>';
  };
  const cleanBodyHtml = [...bodyClone.childNodes].map((n) => prettyNode(n, 0)).filter(Boolean).join('\\n') + '\\n';

  // 4. Visible DOM element inventory with deterministic DOM path & computed visual signature
  const domPath = (el) => {
    const parts = [];
    let cur = el;
    while (cur && cur !== document.body && cur.nodeType === 1) {
      const tag = cur.tagName.toLowerCase();
      if (cur.id && /^[a-zA-Z][\\w-]*$/.test(cur.id)) {
        parts.unshift(tag + '#' + cur.id);
        break;
      }
      let idx = 1;
      let sib = cur.previousElementSibling;
      while (sib) { if (sib.tagName === cur.tagName) idx++; sib = sib.previousElementSibling; }
      parts.unshift(tag + ':nth-of-type(' + idx + ')');
      cur = cur.parentElement;
    }
    return 'body>' + parts.join('>');
  };

  const shortSel = (el) => {
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 3) : [];
    return tag + (el.id ? '#' + el.id : '') + cls.map((c) => '.' + c).join('');
  };

  const elements = [];
  const allEls = [...document.body.querySelectorAll('*')];
  for (const el of allEls) {
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|BR|PATH|CIRCLE|RECT|LINE|POLYLINE|POLYGON|G|DEFS)$/i.test(el.tagName)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const cs = getComputedStyle(el);
    const ownText = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\\s+/g, ' ').trim();
    const text = (el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 120);
    elements.push({
      key: domPath(el),
      selector: shortSel(el),
      tag: el.tagName.toLowerCase(),
      ownText: ownText.slice(0, 120),
      text,
      rect: {
        x: Math.round(r.left + scrollX),
        y: Math.round(r.top + scrollY),
        w: Math.round(r.width),
        h: Math.round(r.height),
      },
      styles: {
        color: cs.color,
        bg: cs.backgroundColor,
        bgImg: cs.backgroundImage === 'none' ? '' : cs.backgroundImage.slice(0, 80),
        borderLeft: cs.borderLeftWidth === '0px' ? '' : cs.borderLeftWidth + ' ' + cs.borderLeftStyle + ' ' + cs.borderLeftColor,
        borderTop: cs.borderTopWidth === '0px' ? '' : cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor,
        radius: cs.borderRadius === '0px' ? '' : cs.borderRadius,
        shadow: cs.boxShadow === 'none' ? '' : cs.boxShadow.slice(0, 80),
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        opacity: cs.opacity,
        textAlign: cs.textAlign,
        display: cs.display,
      },
    });
    if (elements.length >= 600) break;
  }

  return {
    origin,
    href: baseHref,
    title: document.title || '',
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight || 0),
    rawHtml,
    cleanBodyHtml,
    cleanCss: fullCss ? fullCss.trim() + '\\n' : '',
    assetUrls: [...assetUrls],
    elements,
  };
})()`;

/**
 * Deduplicate and cache same-origin assets referenced by a snapshot so screenshots/iframes
 * never break when ephemeral ports close or assets change between steps.
 */
async function localizeAssets(rawHtml, assetUrls, origin, { assetsDir, proxyOrigin }) {
  if (!assetUrls.length && !origin) return rawHtml;
  let html = rawHtml;
  const cachedMap = new Map();

  if (assetsDir) {
    mkdirSync(assetsDir, { recursive: true });
    await Promise.all(assetUrls.slice(0, 80).map(async (url) => {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
        if (!res.ok) return;
        const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        // Only cache non-HTML static assets (images, fonts, icons, svgs)
        if (!mime || mime.startsWith('text/html') || mime.includes('javascript')) return;
        const buf = Buffer.from(await res.arrayBuffer());
        if (!buf.length || buf.length > MAX_CACHED_ASSET_BYTES) return;
        const ext = EXT_FROM_MIME[mime] || extname(new URL(url).pathname) || '.bin';
        const name = `${sha256(buf).slice(0, 16)}${ext}`;
        const dest = join(assetsDir, name);
        if (!existsSync(dest)) writeFileSync(dest, buf);
        cachedMap.set(url, `/__assets/${name}`);
      } catch {}
    }));
  }

  for (const [origUrl, localPath] of cachedMap.entries()) {
    html = html.split(origUrl).join(localPath);
    if (origUrl.includes('&')) html = html.split(origUrl.replace(/&/g, '&amp;')).join(localPath);
  }

  // Rewrite any remaining same-origin asset references to proxy route if target is a live dev server
  if (proxyOrigin && origin) {
    const escapedOrigin = origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    html = html.replace(new RegExp(escapedOrigin + '(?=/[^"\'\\s)]*)', 'g'), '/__proxy');
  }
  return html;
}

/**
 * Capture a live HTML + CSS + DOM + rule snapshot for one viewport using an open CDP browser.
 */
export async function captureViewportSnapshot(browser, url, {
  width = 1440,
  height = 900,
  delay = 0,
  steps = '',
  assetsDir = null,
  proxyOrigin = false,
} = {}) {
  const tab = await browser.tab();
  const viewport = `${width}x${height}`;
  const notes = [];
  try {
    const pending = new Map();
    const busy = () => [...pending.values()].some((t) => Date.now() - t < delay + 3000);
    let loaded = false, status = 0, mainFrame, lastNet = Date.now();

    tab.on((method, p) => {
      if (method === 'Network.requestWillBeSent' && !['EventSource', 'WebSocket', 'Ping'].includes(p.type) && (!mainFrame || p.frameId === mainFrame)) {
        pending.set(p.requestId, Date.now());
        lastNet = Date.now();
      }
      if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
        pending.delete(p.requestId);
        lastNet = Date.now();
      }
      if (method === 'Network.responseReceived' && p.type === 'Document' && p.frameId === mainFrame) {
        status = p.response.status;
      }
      if (method === 'Page.loadEventFired') loaded = true;
      if (method === 'Page.javascriptDialogOpening') tab.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
      if (method === 'Runtime.exceptionThrown') {
        notes.push(`Page error: ${(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'unknown').split('\n')[0]}`);
      }
    });

    await Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable'].map((m) => tab.send(m)));
    mainFrame = (await tab.send('Page.getFrameTree')).frameTree.frame.id;
    await tab.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
    if (width < 700) await tab.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await tab.send('Network.setCacheDisabled', { cacheDisabled: true });
    await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: DETECT + '\nif (window === top) __unslopWatch();' });

    const nav = await tab.send('Page.navigate', { url });
    if (nav.errorText) throw new Error(`Could not open ${url}: ${nav.errorText}. Is the dev server running?`);

    // Wait for page + fonts + network to settle
    const quiet = Math.max(250, delay + 150);
    const start = Date.now();
    while (Date.now() - start < 12000) {
      await sleep(50);
      if (loaded && !busy() && Date.now() - lastNet > quiet) break;
    }
    await tab.eval('document.fonts && document.fonts.ready ? document.fonts.ready.catch(()=>{}) : true').catch(() => {});
    // Finish finite entrance animations so mid-frame color/opacity states don't create noisy diffs
    await tab.eval(`(() => { for (const a of document.getAnimations ? document.getAnimations() : []) { const it = a.effect && a.effect.getTiming && a.effect.getTiming().iterations; if (it !== Infinity) { try { a.finish(); } catch {} } } })()`).catch(() => {});
    if (steps) {
      await runSteps(tab, steps);
      await sleep(250);
    }

    if (status >= 400) notes.push(`HTTP ${status}`);

    // Run unslop detectors (for rule-delta feedback to models!)
    const detected = await tab.eval('typeof __unslopDetect === "function" ? __unslopDetect() : null').catch(() => null);
    const extracted = await tab.eval(EXTRACT_SCRIPT);

    const html = await localizeAssets(extracted.rawHtml, extracted.assetUrls, extracted.origin, {
      assetsDir,
      proxyOrigin,
    });
    // Strip ephemeral capture origin from diff representations so port changes never create noisy diffs
    const stripOrigin = (s) => (extracted.origin ? s.split(extracted.origin).join('') : s);
    const cleanBodyHtml = stripOrigin(extracted.cleanBodyHtml);
    const cleanCss = stripOrigin(extracted.cleanCss);

    const findings = (detected?.findings || []).map((f) => ({
      rule: f.rule,
      confidence: f.confidence,
      id: f.id || `${f.rule}`,
      message: f.message,
      selector: f.selector || '',
      text: f.text || '',
    }));

    const metrics = {
      words: detected?.metrics?.words ?? 0,
      controls: detected?.metrics?.controls ?? 0,
      fontSizes: detected?.fontSizes?.length ?? 0,
      height: extracted.scrollHeight,
    };

    return {
      viewport,
      width,
      height,
      label: width < 700 ? `Phone (${width}px)` : `PC (${width}px)`,
      title: extracted.title,
      scrollWidth: extracted.scrollWidth,
      scrollHeight: extracted.scrollHeight,
      html,
      cleanBodyHtml,
      cleanCss,
      contentHash: sha256(cleanBodyHtml + '\n/*CSS*/\n' + cleanCss),
      elements: extracted.elements,
      metrics,
      findings,
      notes,
    };
  } finally {
    await tab.close();
  }
}

/**
 * Capture Desktop + Mobile snapshots in parallel for a URL.
 */
export async function captureStateSnapshots(browser, url, {
  viewports = [[1440, 900], [390, 844]],
  delay = 0,
  steps = '',
  assetsDir = null,
  proxyOrigin = false,
} = {}) {
  const list = await Promise.all(
    viewports.map(([width, height]) => captureViewportSnapshot(browser, url, {
      width, height, delay, steps, assetsDir, proxyOrigin,
    }))
  );
  const views = {};
  for (const snap of list) views[snap.viewport] = snap;
  return views;
}

/**
 * Compute a concise, structured diff between two captured viewport snapshots (`before` and `after`).
 */
export function computeSnapshotDiff(before, after) {
  if (!before || !after) {
    return {
      htmlDiff: '', cssDiff: '', changed: { added: [], removed: [], modified: [] },
      focusRange: null, beforeHighlights: [], afterHighlights: [],
      metricsDelta: null, rulesDelta: null, hasVisualChange: false,
    };
  }

  const htmlDiff = unifiedDiff(before.cleanBodyHtml || '', after.cleanBodyHtml || '', {
    oldName: 'before.html',
    newName: 'after.html',
    context: 2,
  });
  const cssDiff = unifiedDiff(before.cleanCss || '', after.cleanCss || '', {
    oldName: 'before.css',
    newName: 'after.css',
    context: 2,
  });

  // Match visible elements using identity-first matching (parent + tag + text) before positional fallback
  // so deleting or inserting a sibling does not falsely flag shifted siblings as modified.
  const bList = before.elements || [];
  const aList = after.elements || [];
  const parentOf = (k) => {
    const idx = k.lastIndexOf('>');
    return idx >= 0 ? k.slice(0, idx) : '';
  };

  const bUsed = new Set();
  const aUsed = new Set();
  const pairs = [];

  // Pass 1: exact identity (same parent, tag, selector, non-empty text)
  const aByIdentity = new Map();
  for (let i = 0; i < aList.length; i++) {
    const a = aList[i];
    if (!a.ownText) continue;
    const sig = `${parentOf(a.key)}|${a.selector}|${a.ownText}`;
    (aByIdentity.get(sig) || aByIdentity.set(sig, []).get(sig)).push(i);
  }
  for (let i = 0; i < bList.length; i++) {
    const b = bList[i];
    if (!b.ownText) continue;
    const sig = `${parentOf(b.key)}|${b.selector}|${b.ownText}`;
    const bucket = aByIdentity.get(sig);
    if (bucket && bucket.length) {
      const ai = bucket.shift();
      bUsed.add(i);
      aUsed.add(ai);
      pairs.push([b, aList[ai]]);
    }
  }

  // Pass 2: same parent + tag + non-empty text (even if class/selector changed, e.g. removing a badge class)
  const aByText = new Map();
  for (let i = 0; i < aList.length; i++) {
    if (aUsed.has(i)) continue;
    const a = aList[i];
    if (!a.ownText) continue;
    const sig = `${parentOf(a.key)}|${a.tag}|${a.ownText}`;
    (aByText.get(sig) || aByText.set(sig, []).get(sig)).push(i);
  }
  for (let i = 0; i < bList.length; i++) {
    if (bUsed.has(i)) continue;
    const b = bList[i];
    if (!b.ownText) continue;
    const sig = `${parentOf(b.key)}|${b.tag}|${b.ownText}`;
    const bucket = aByText.get(sig);
    if (bucket && bucket.length) {
      const ai = bucket.shift();
      bUsed.add(i);
      aUsed.add(ai);
      pairs.push([b, aList[ai]]);
    }
  }

  // Pass 3: exact DOM path + same tag for remaining elements (e.g. renamed button text or container style edits)
  const aByKey = new Map();
  for (let i = 0; i < aList.length; i++) {
    if (!aUsed.has(i)) aByKey.set(aList[i].key, i);
  }
  for (let i = 0; i < bList.length; i++) {
    if (bUsed.has(i)) continue;
    const b = bList[i];
    const ai = aByKey.get(b.key);
    if (ai !== undefined && aList[ai].tag === b.tag) {
      bUsed.add(i);
      aUsed.add(ai);
      pairs.push([b, aList[ai]]);
    }
  }

  const added = [];
  const removed = [];
  const modified = [];
  const beforeHighlights = [];
  const afterHighlights = [];
  const ys = [];

  const trackY = (rect) => {
    if (!rect || rect.h <= 0) return;
    // Ignore full-page wrappers when computing tight auto-focus scroll target
    if (rect.h > Math.max(before.scrollHeight, after.scrollHeight) * 0.85 && rect.h > 600) return;
    ys.push([rect.y, rect.y + rect.h]);
  };

  for (let i = 0; i < bList.length; i++) {
    if (bUsed.has(i)) continue;
    const b = bList[i];
    removed.push({ key: b.key, selector: b.selector, tag: b.tag, text: b.text, rect: b.rect });
    beforeHighlights.push(b.key);
    trackY(b.rect);
  }

  for (let i = 0; i < aList.length; i++) {
    if (aUsed.has(i)) continue;
    const a = aList[i];
    added.push({ key: a.key, selector: a.selector, tag: a.tag, text: a.text, rect: a.rect });
    afterHighlights.push(a.key);
    trackY(a.rect);
  }

  for (const [b, a] of pairs) {
    const diffs = [];
    if (b.ownText !== a.ownText) {
      diffs.push({ prop: 'text', before: b.ownText, after: a.ownText });
    }
    for (const prop of Object.keys(a.styles || {})) {
      const bv = b.styles?.[prop] ?? '';
      const av = a.styles?.[prop] ?? '';
      if (bv !== av) diffs.push({ prop, before: bv, after: av });
    }
    if (diffs.length) {
      modified.push({ key: a.key, beforeKey: b.key, selector: a.selector, tag: a.tag, text: a.text, rect: a.rect, beforeRect: b.rect, changes: diffs });
      beforeHighlights.push(b.key);
      afterHighlights.push(a.key);
      trackY(a.rect);
      trackY(b.rect);
    }
  }

  // Prefer leaf/specific elements in focus & highlights rather than giant parent containers
  let focusRange = null;
  if (ys.length) {
    const y0 = Math.min(...ys.map((p) => p[0]));
    const y1 = Math.max(...ys.map((p) => p[1]));
    focusRange = { y0: Math.max(0, y0 - 80), y1: y1 + 80 };
  }

  // Rule delta (measured high-confidence findings)
  const highRules = (snap) => {
    const counts = new Map();
    for (const f of snap.findings || []) {
      if (f.confidence !== 'high') continue;
      counts.set(f.rule, (counts.get(f.rule) || 0) + 1);
    }
    return counts;
  };
  const bRules = highRules(before);
  const aRules = highRules(after);
  const fixed = [];
  const introduced = [];
  const remaining = [];
  const allRuleIds = new Set([...bRules.keys(), ...aRules.keys()]);
  for (const r of [...allRuleIds].sort((x, y) => x - y)) {
    const bc = bRules.get(r) || 0;
    const ac = aRules.get(r) || 0;
    if (ac < bc) fixed.push(r);
    if (ac > bc) introduced.push(r);
    if (ac > 0) remaining.push(r);
  }

  const metricsDelta = {
    words: [before.metrics?.words ?? 0, after.metrics?.words ?? 0],
    controls: [before.metrics?.controls ?? 0, after.metrics?.controls ?? 0],
    fontSizes: [before.metrics?.fontSizes ?? 0, after.metrics?.fontSizes ?? 0],
    height: [before.metrics?.height ?? 0, after.metrics?.height ?? 0],
  };

  return {
    htmlDiff,
    cssDiff,
    changed: {
      added: added.slice(0, 30),
      removed: removed.slice(0, 30),
      modified: modified.slice(0, 30),
    },
    focusRange,
    beforeHighlights: beforeHighlights.slice(0, 40),
    afterHighlights: afterHighlights.slice(0, 40),
    metricsDelta,
    rulesDelta: { fixed, introduced, remaining },
    hasVisualChange: Boolean(htmlDiff || cssDiff || added.length || removed.length || modified.length),
  };
}

/**
 * Format a compact markdown report of HTML, CSS, style, and rule changes for AI models.
 */
export function formatDiffForModel(viewDiffs, { title = '', rule = null, files = [], sourceDiff = '' } = {}) {
  const lines = [];
  if (title) lines.push(`## ${rule ? `#${rule} ` : ''}${title}`);
  if (files.length) lines.push(`Files: ${files.join(', ')}`);

  for (const [vp, diff] of Object.entries(viewDiffs)) {
    const m = diff.metricsDelta;
    const rd = diff.rulesDelta;
    if (!m) continue;
    const fmt = (pair, unit = '') => {
      const d = pair[1] - pair[0];
      return `${pair[0]}${unit} -> ${pair[1]}${unit}${d ? ` (${d > 0 ? '+' : ''}${d})` : ''}`;
    };
    const fixedStr = rd?.fixed?.length ? rd.fixed.map((r) => `#${r}`).join(' ') : 'none';
    const newStr = rd?.introduced?.length ? rd.introduced.map((r) => `#${r}`).join(' ') : 'none';
    lines.push(`- ${vp}: words ${fmt(m.words)} | font sizes ${fmt(m.fontSizes)} | height ${fmt(m.height, 'px')} | fixed: ${fixedStr} | new issues: ${newStr}`);
  }

  // Show primary viewport's HTML & CSS diff (avoid repeating identical desktop/mobile markup)
  const entries = Object.entries(viewDiffs);
  const primary = entries[0];
  if (primary) {
    const [vp, diff] = primary;
    if (diff.htmlDiff) {
      const snippet = diff.htmlDiff.split('\n').slice(0, 60).join('\n');
      lines.push('', `### HTML diff (${vp})`, '```diff', snippet.trimEnd(), '```');
    }
    if (diff.cssDiff) {
      const snippet = diff.cssDiff.split('\n').slice(0, 50).join('\n');
      lines.push('', `### CSS diff (${vp})`, '```diff', snippet.trimEnd(), '```');
    }
    const styleMods = (diff.changed?.modified || []).filter((m) => m.changes.some((c) => c.prop !== 'text')).slice(0, 8);
    if (styleMods.length) {
      lines.push('', `### Style changes (${vp})`);
      for (const item of styleMods) {
        const desc = item.changes.slice(0, 4).map((c) => `${c.prop}: ${c.before || 'none'} -> ${c.after || 'none'}`).join('; ');
        lines.push(`- \`${item.selector}\`: ${desc}`);
      }
    }
    // Note if mobile HTML differed from desktop HTML
    const mobile = entries.find(([k]) => Number(k.split('x')[0]) < 700);
    if (mobile && mobile[0] !== vp && mobile[1].htmlDiff && mobile[1].htmlDiff !== diff.htmlDiff) {
      const snippet = mobile[1].htmlDiff.split('\n').slice(0, 40).join('\n');
      lines.push('', `### Mobile-specific HTML diff (${mobile[0]})`, '```diff', snippet.trimEnd(), '```');
    }
  }

  if (sourceDiff) {
    const snippet = sourceDiff.split('\n').slice(0, 60).join('\n');
    lines.push('', '### Source patch', '```diff', snippet.trimEnd(), '```');
  }

  return lines.join('\n') + '\n';
}

/**
 * Helper to inline `/__assets/<name>` URLs as data URIs when exporting a standalone static HTML review.
 */
export function inlineAssetsIntoHtml(html, assetsDir) {
  if (!assetsDir || !existsSync(assetsDir)) return html;
  const MIME_FROM_EXT = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
    '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
    '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  };
  return html.replace(/\/__assets\/([a-zA-Z0-9._-]+)/g, (match, name) => {
    const p = join(assetsDir, name);
    if (!existsSync(p)) return match;
    const mime = MIME_FROM_EXT[extname(name).toLowerCase()] || 'application/octet-stream';
    return `data:${mime};base64,${readFileSync(p).toString('base64')}`;
  });
}
