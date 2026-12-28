// Runs inside the page. Two globals:
//   __unslopWatch()  installed before the page loads; records layout shifts and loading phases
//   __unslopDetect() run once the page has settled; returns findings, copy inventory and metrics
// Findings are candidates. "high" means measured, "review" means a person or model must judge it.

window.__unslopWatch = function () {
  const log = (window.__unslopLog = { shifts: [], phases: [] }); // times are epoch ms, so they survive a page change

  const name = (el) => {
    if (!el || el.nodeType !== 1) return '(text)';
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3) : [];
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls.map((c) => '.' + c).join('');
  };
  const box = (r) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });

  let nativeShift = false;
  try {
    if (typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('layout-shift')) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          log.shifts.push({
            at: Math.round(performance.timeOrigin + e.startTime),
            score: e.value,
            afterInput: e.hadRecentInput,
            moved: (e.sources || []).map((s) => {
              const el = s.node && s.node.nodeType === 3 ? s.node.parentElement : s.node;
              return {
                el: name(el),
                text: ((el && el.textContent) || '').trim().replace(/\s+/g, ' ').slice(0, 50),
                interactive: !!(el && el.matches && (el.matches('a,button,input,select,textarea') || el.querySelector('a,button,input,select,textarea'))),
                from: box(s.previousRect),
                to: box(s.currentRect),
              };
            }),
          });
        }
      }).observe({ type: 'layout-shift', buffered: true });
      nativeShift = true;
    }
  } catch {}

  // Fallback for engines without the Layout Instability API (Firefox): track geometry changes between samples.
  let prevRects = new WeakMap(), lastW = innerWidth, lastH = innerHeight, lastInput = -Infinity;
  if (!nativeShift) {
    const markInput = () => { lastInput = performance.now(); };
    for (const ev of ['pointerdown', 'mousedown', 'keydown', 'touchstart']) addEventListener(ev, markInput, { capture: true, passive: true });
  }
  const scrollOf = (el) => {
    let x = scrollX, y = scrollY;
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) { x += p.scrollLeft; y += p.scrollTop; }
    return [x, y];
  };
  const trackShifts = () => {
    if (nativeShift || !document.body) return;
    if (document.readyState === 'loading' || [...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => !l.sheet)) return;
    if (innerWidth !== lastW || innerHeight !== lastH) { prevRects = new WeakMap(); lastW = innerWidth; lastH = innerHeight; }
    const moved = [], seenDelta = new Map();
    const animated = new Set((document.getAnimations?.() || []).map((a) => a.effect?.target).filter(Boolean));
    for (const el of document.body.querySelectorAll('*')) {
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|BR)$/.test(el.tagName) || animated.has(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const [sx, sy] = scrollOf(el);
      const cur = { x: Math.round(r.x + sx), y: Math.round(r.y + sy), w: Math.round(r.width), h: Math.round(r.height), vx: Math.round(r.x), vy: Math.round(r.y) };
      const prev = prevRects.get(el);
      prevRects.set(el, cur);
      if (!prev) continue;
      const dx = cur.x - prev.x, dy = cur.y - prev.y;
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
      seenDelta.set(el, `${dx},${dy}`);
      moved.push({ el, prev, cur, dx, dy });
    }
    const top = moved.filter(({ el, dx, dy }) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (seenDelta.get(p) === `${dx},${dy}`) return false;
      return true;
    });
    if (!top.length) return;
    const viewArea = Math.max(1, innerWidth * innerHeight), viewMax = Math.max(1, innerWidth, innerHeight);
    let area = 0, maxDist = 0;
    for (const { prev, cur, dx, dy } of top) {
      const x1 = Math.max(0, Math.min(prev.vx, cur.vx)), y1 = Math.max(0, Math.min(prev.vy, cur.vy));
      const x2 = Math.min(innerWidth, Math.max(prev.vx + prev.w, cur.vx + cur.w)), y2 = Math.min(innerHeight, Math.max(prev.vy + prev.h, cur.vy + cur.h));
      if (x2 > x1 && y2 > y1) area += (x2 - x1) * (y2 - y1);
      maxDist = Math.max(maxDist, Math.abs(dx), Math.abs(dy));
    }
    log.shifts.push({
      at: Date.now(),
      score: Math.min(1, area / viewArea) * (maxDist / viewMax),
      afterInput: performance.now() - lastInput < 500,
      moved: top.slice(0, 10).map(({ el, prev, cur }) => ({
        el: name(el),
        text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 50),
        interactive: !!(el.matches && (el.matches('a,button,input,select,textarea') || el.querySelector('a,button,input,select,textarea'))),
        from: { x: prev.vx, y: prev.vy, w: prev.w, h: prev.h },
        to: { x: cur.vx, y: cur.vy, w: cur.w, h: cur.h },
      })),
    });
  };

  const SKELETON = '[class*="skeleton" i],[class*="skel" i],[class*="shimmer" i],[class*="placeholder-glow" i],[class*="animate-pulse" i],[class*="loading-bar" i],[class*="loading-card" i],[data-skeleton],[data-slot="skeleton"]';
  const SPINNER = '[role="progressbar"]:not([aria-valuenow]),[class*="spinner" i],[class*="animate-spin" i],[class*="loader" i]';
  const EMPTY = /^(no [\w' -]{2,30}(yet|found|available|here|to show)|nothing (here|yet|to (see|show))|you (don.t|do not) have any|you have no )/i;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 3 || r.height < 3) return false;
    return el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true;
  };

  const sample = () => {
    if (!document.body) return;
    trackShifts();
    const blocks = [];
    for (const el of document.querySelectorAll(SKELETON)) {
      if (!shown(el) || el.parentElement.closest(SKELETON)) continue;
      const leaves = [...el.querySelectorAll('*')].filter((n) => !n.children.length && !n.textContent.trim() && shown(n));
      for (const n of leaves.length ? leaves : [el]) {
        const r = n.getBoundingClientRect();
        if (r.width <= 20 && r.height <= 20) continue; // a pulsing dot is rule 13, not a loading state
        blocks.push([Math.round(r.x / 8), Math.round(r.y / 8), Math.round(r.width / 8), Math.round(r.height / 8)].join());
      }
    }
    let kind = 'content', detail = '';
    if (blocks.length) {
      kind = 'skeleton';
      const cols = new Set(blocks.map((b) => b.split(',')[0])).size;
      detail = `${blocks.length} blocks, ${cols} left edges`;
    } else if ([...document.querySelectorAll(SPINNER)].some(shown)) {
      kind = 'spinner';
    } else {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n, chars = 0;
      while ((n = walker.nextNode())) {
        const t = n.textContent.trim();
        if (!t || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(n.parentElement.tagName)) continue;
        chars += t.length;
        if (t.length < 80 && EMPTY.test(t) && shown(n.parentElement)) { kind = 'empty'; detail = t; break; }
      }
      if (kind === 'content' && chars < 3) kind = 'blank';
    }
    const last = log.phases[log.phases.length - 1];
    if (last && last.kind === kind) {
      if (kind !== 'skeleton') return;
      // The same skeleton with fewer blocks is panels resolving, not a second skeleton.
      const old = new Set(last.blocks);
      if (blocks.filter((b) => old.has(b)).length >= blocks.length * 0.5) return;
    }
    log.phases.push({ at: Date.now(), kind, detail, blocks });
  };
  let timer = setInterval(sample, 50);
  window.__unslopStop = () => { clearInterval(timer); sample(); return log; };
  window.__unslopRestart = () => { clearInterval(timer); log.shifts = []; log.phases = []; prevRects = new WeakMap(); lastW = innerWidth; lastH = innerHeight; sample(); timer = setInterval(sample, 50); };
};

window.__unslopDetect = function () {
  const findings = [];
  const all = [...document.body.querySelectorAll('*')].filter((el) => !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|BR)$/.test(el.tagName));
  const style = (el, pseudo) => getComputedStyle(el, pseudo);
  const rect = (el) => el.getBoundingClientRect();
  const visible = (el) => {
    const r = rect(el);
    return r.width > 1 && r.height > 1 && (!el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  };
  const text = (el) => (el.innerText ?? el.textContent ?? '').trim().replace(/\s+/g, ' ');
  const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim().replace(/\s+/g, ' ');
  const words = (s) => (s.match(/[\p{L}\p{N}$€£%.,'’-]+/gu) || []).length;
  const seen = all.filter(visible);
  const leaf = (el) => text(el) && ![...el.children].some((c) => text(c) && !/^(B|I|EM|STRONG|SPAN|SMALL|TIME|CODE|A|SVG|ABBR)$/i.test(c.tagName));
  const leaves = (el) => {
    const out = [];
    const walk = (n) => {
      if (!visible(n) || !text(n)) return;
      const kids = [...n.children].filter((c) => visible(c) && text(c));
      const own = [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
      if (own || !kids.length) out.push(n); else kids.forEach(walk);
    };
    walk(el);
    return out;
  };

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const colors = new Map();
  const rgba = (c) => {
    if (!colors.has(c)) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = c;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      colors.set(c, { r, g, b, a: a / 255 });
    }
    return colors.get(c);
  };
  const chroma = (c) => { const { r, g, b, a } = rgba(c); return a < 0.15 ? 0 : Math.max(r, g, b) - Math.min(r, g, b); };
  const solid = (c) => rgba(c).a > 0.15;

  const path = (el) => {
    const part = (n) => {
      if (n.id && !/\d{3,}|:/.test(n.id)) return '#' + n.id;
      const cls = typeof n.className === 'string' ? n.className.trim().split(/\s+/).filter((c) => c && !/[:[\]/]/.test(c)).slice(0, 2) : [];
      return n.tagName.toLowerCase() + cls.map((c) => '.' + c).join('');
    };
    const bits = [];
    for (let n = el; n && n !== document.body && bits.length < 3; n = n.parentElement) {
      bits.unshift(part(n));
      if (n.id) break;
    }
    return bits.join(' > ');
  };
  const place = (el) => { const r = rect(el); return { x: Math.round(r.x + scrollX), y: Math.round(r.y + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
  const add = (rule, confidence, message, els, extra) => {
    els = [].concat(els).filter(Boolean);
    findings.push({ rule, confidence, message, selector: els[0] ? path(els[0]) : '', text: els[0] ? text(els[0]).slice(0, 90) : '', count: els.length, boxes: els.slice(0, 12).map(place), ...extra });
  };
  const group = (els) => {
    const by = new Map();
    for (const el of els) { const k = path(el); by.set(k, [...(by.get(k) || []), el]); }
    return [...by.values()];
  };

  const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role="button"],[role="link"],[role="tab"],[role="option"],[role="menuitem"],[onclick]';
  const ACTION = 'a[href],button,[role="button"],[role="link"]';

  // Repeated rows or cards: three or more alike siblings, each holding at least two pieces of text.
  const lists = [];
  for (const parent of seen) {
    if (parent.closest('nav,select,[role="tablist"],[role="radiogroup"],[role="listbox"],[role="menu"]')) continue;
    const kids = [...parent.children].filter(visible);
    const byTag = new Map();
    for (const k of kids) {
      if (/^(P|H[1-6]|LABEL|OPTION|BUTTON|INPUT|TD|TH|DT|DD)$/.test(k.tagName)) continue;
      const key = k.tagName + '|' + Math.round(rect(k).width / 6);
      byTag.set(key, [...(byTag.get(key) || []), k]);
    }
    for (const rows of byTag.values()) {
      if (rows.length < 3) continue;
      const good = rows.filter((r) => { const h = rect(r).height; return h >= 24 && h <= 420 && leaves(r).length >= 2 && !r.querySelector('input:not([type="checkbox"]),select,textarea'); });
      if (good.length >= 3 && good.length >= rows.length * 0.7) lists.push(good);
    }
  }

  // 1. Colored left borders: a real border, an inset shadow, a pseudo-element or a thin child.
  const bars = [];
  for (const el of seen) {
    const r = rect(el), s = style(el);
    if (r.height < 24 || r.width < 60 || el.closest('blockquote,pre,code')) continue;
    const [top, right, bottom, left] = ['Top', 'Right', 'Bottom', 'Left'].map((d) => ({ w: s[`border${d}Style`] === 'none' ? 0 : parseFloat(s[`border${d}Width`]), c: s[`border${d}Color`] }));
    const strip = [left, right].find((b, i) => {
      const other = i ? left : right;
      return b.w >= 2 && chroma(b.c) > 40 && (b.w > other.w || b.c !== other.c) && b.w > Math.min(top.w, bottom.w);
    });
    let how = strip && 'border';
    if (!how) {
      const inset = s.boxShadow.match(/(rgba?\([^)]+\)|color\([^)]+\)|oklch\([^)]+\)) (-?[\d.]+)px 0px 0px 0px inset/);
      if (inset && Math.abs(inset[2]) >= 2 && Math.abs(inset[2]) <= 10 && chroma(inset[1]) > 40) how = 'inset shadow';
    }
    for (const p of how ? [] : ['::before', '::after']) {
      const q = style(el, p);
      if (q.content === 'none' || q.position !== 'absolute') continue;
      const w = parseFloat(q.width), h = parseFloat(q.height);
      if (w >= 2 && w <= 10 && h >= r.height * 0.6 && chroma(q.backgroundColor) > 40) how = p;
    }
    if (!how) {
      const thin = [...el.children].find((c) => {
        const q = rect(c);
        return q.width >= 2 && q.width <= 10 && q.height >= r.height * 0.6 && !text(c) && Math.min(Math.abs(q.left - r.left), Math.abs(q.right - r.right)) < 6 && chroma(style(c).backgroundColor) > 40;
      });
      if (thin) how = 'thin child element';
    }
    if (how) bars.push(Object.assign(el, { __how: how }));
  }
  for (const g of group(bars)) {
    const current = g.length === 1 && g[0].closest('nav,[role="navigation"],[role="tablist"],[aria-current]');
    add(1, current ? 'review' : 'high', `Colored side bar (${g[0].__how})${current ? ' marking the current item' : ''}`, g);
  }

  // 2. Extra text: helper lines beside labels, intros under titles, captions that narrate a button.
  const NARRATE = /\b(click(ing)?|press(ing)?|tap(ping)?|hit(ting)?) (on )?(this|the)\b.*\b(button|link|icon)\b/i;
  const RESTATE = /^(please )?(choose|select|enter|pick|type|provide|specify|add|set|use this|this (is|will|field|lets|allows)|here you can|only)\b/i;
  // Never extra: what cannot be undone, what it costs, and formats people cannot guess.
  const NEEDED = /\b(undone|permanent(ly)?|irreversibl[ey]|deletes?|lost|refund(s|ed)?|charged?|renews?)\b|\d+ (digits|characters|letters|numbers|[kmg]b)\b/i;
  const helpers = new Set();
  for (const label of seen.filter((el) => el.matches('label,legend,[class*="label" i]') && leaf(el) && words(text(el)) <= 6)) {
    const scope = label.parentElement;
    if (!label.matches('label,legend') && !scope.querySelector('input,select,textarea,[role="combobox"],[role="switch"]')) continue;
    for (const el of leaves(scope)) {
      if (el === label || label.contains(el) || el.closest(INTERACTIVE) || el.closest('[role="alert"],[aria-live],label')) continue;
      if (scope.querySelectorAll('label,legend').length > 3) continue;
      if (words(text(el)) >= 4 && !NEEDED.test(text(el))) helpers.add(el);
    }
  }
  for (const el of helpers) add(2, RESTATE.test(text(el)) ? 'high' : 'review', 'Helper text beside a labeled field', el);
  for (const el of seen) {
    if (helpers.has(el) || !leaf(el)) continue;
    const t = text(el);
    if (words(t) > 3 && NARRATE.test(t)) add(2, 'high', 'Text that narrates a control', el);
  }
  for (const h of seen.filter((el) => /^H[1-3]$/.test(el.tagName))) {
    const next = h.nextElementSibling || (h.parentElement.children.length === 1 && h.parentElement.nextElementSibling);
    if (!next || !visible(next) || !leaf(next) || next.matches('pre,ul,ol,table,figure,blockquote') || next.closest(INTERACTIVE) || words(text(next)) < 6) continue;
    if (h.closest('article,li') || lists.some((rows) => rows.some((r) => r.contains(h))) || NEEDED.test(text(next)) || findings.some((f) => f.text === text(next).slice(0, 90))) continue;
    if (/^(welcome|good (morning|afternoon|evening)|hi|hello|hey)\b/i.test(text(next))) continue; // rule 5
    const stems = (s) => new Set((s.toLowerCase().match(/[a-z]{4,}/g) || []).map((w) => w.slice(0, 6)));
    const a = stems(text(h)), b = stems(text(next));
    const repeats = [...a].some((w) => b.has(w));
    add(2, 'review', repeats ? 'Intro sentence repeats its heading' : 'Intro sentence under a heading', next);
  }

  // 3. Nested modals: two dialogs or two page-dimming layers on screen together.
  const view = innerWidth * innerHeight;
  let dialogs = seen.filter((el) => el.matches('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"]'));
  dialogs = dialogs.filter((d) => !dialogs.some((o) => o !== d && o.contains(d) && rect(d).width * rect(d).height > rect(o).width * rect(o).height * 0.9));
  const dims = seen.filter((el) => {
    const r = rect(el), s = style(el), a = rgba(s.backgroundColor).a;
    return s.position === 'fixed' && r.width * r.height >= view * 0.95 && a > 0.08 && a < 0.97;
  });
  if (dialogs.length > 1) add(3, 'high', `${dialogs.length} dialogs open at once`, dialogs);
  else if (dims.length > 1) add(3, 'high', `${dims.length} page-dimming layers stacked`, dims);
  // With several open, the buttons underneath are covered, so only look inside a lone dialog.
  for (const d of dialogs.length === 1 ? dialogs : []) {
    const openers = [...d.querySelectorAll('[aria-haspopup="dialog"],[data-bs-toggle="modal"],[data-modal-target]')].filter(visible);
    if (openers.length) add(3, 'review', 'Control inside a dialog opens another dialog', openers);
  }

  // 4. Plain copy: slogans where a name belongs, buttons that do not say what happens.
  const SLOGAN = /!|\b(finally|delightful(ly)?|magic(al)?|journey|breathe|goodbye|say hello|better together|sleep well|made (easy|simple)|never before|fingertips|peace of mind|awaits?|stay on top|all in one place)\b/i;
  const CHEER = /^(let.?s (go|do (it|this))|get started|explore|dive in|start now|do it|got it|sounds good|learn more|read more)[!.→ ]*$/i;
  const headings = seen.filter((el) => el.matches('h1,h2,h3,h4,h5,h6,[role="heading"],legend') && text(el));
  const buttons = seen.filter((el) => el.matches('button,[role="button"],input[type="submit"],a[class*="btn" i],a[class*="button" i]') && (text(el) || el.value));
  const rowTitles = lists.flatMap((rows) => rows.map((r) => leaves(r)[0])).filter((el) => el && !el.closest('h1,h2,h3,h4,h5,h6'));
  for (const el of [...headings, ...rowTitles]) if (SLOGAN.test(text(el)) && words(text(el)) <= 14) add(4, 'review', 'Reads as a slogan, not a name', el);
  for (const el of buttons) { const t = text(el) || el.value; if (CHEER.test(t)) add(4, 'high', `Button "${t}" is a cheer, not an action`, el); }

  // 5. Critique it, then delete more.
  for (const el of seen) {
    if (!leaf(el) || el.closest(INTERACTIVE)) continue;
    const t = text(el);
    if (words(t) <= 16 && /^((welcome( back)?|good (morning|afternoon|evening))\b|(hi|hello|hey)( there)?,)|\bhere.?s? (is )?(what|your|an overview)\b.*\b(today|happening|glance|overview|summary)\b/i.test(t)) add(5, 'high', 'Greeting or filler line', el);
  }
  const statRows = [];
  for (const parent of seen) {
    const kids = [...parent.children].filter(visible);
    if (kids.length < 3 || kids.length > 8) continue;
    const tiles = kids.filter((k) => {
      const l = [k, ...k.querySelectorAll('*')].filter((x) => visible(x) && own(x));
      if (l.length < 2 || words(text(k)) > 10) return false;
      const n = l.find((x) => /^[^\p{L}]*\d[\d.,]*\s*([%kKmMx+★]|\/\s*\d+)?$/u.test(own(x)));
      return n && l.some((x) => x !== n && parseFloat(style(n).fontSize) >= parseFloat(style(x).fontSize) * 1.25);
    });
    if (tiles.length === kids.length) statRows.push(parent);
  }
  for (const el of statRows) add(5, 'review', `${el.children.length} stat tiles. Who acts on these numbers here?`, el);
  const main = lists.filter((rows) => !statRows.some((s) => s.contains(rows[0]))).sort((a, b) => b.length - a.length)[0];
  for (const parent of seen) {
    const kids = [...parent.children].filter(visible);
    if (kids.length < 3 || !kids.every((k) => k.matches('button,a,[role="tab"],[role="button"],label') && words(text(k)) <= 3)) continue;
    if (/^all\b/i.test(text(kids[0])) && main && main.length <= 12) add(5, 'review', `Filters over a list of ${main.length}`, parent);
  }
  for (const rows of lists) {
    if (statRows.some((s) => s.contains(rows[0]))) continue;
    const tally = new Map();
    for (const row of rows) {
      for (const l of new Set(leaves(row))) {
        if (l.closest(ACTION) && !l.closest(ACTION).contains(row)) continue;
        const key = text(l).toLowerCase().replace(/\b(mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\d+/g, '#');
        if (words(key.replace(/#/g, '')) >= 3) tally.set(key, [...(tally.get(key) || []), l]);
      }
    }
    for (const [key, els] of tally) if (els.length >= Math.max(3, rows.length * 0.8)) add(5, 'high', `Every row repeats "${key}"`, els);
  }

  // 6. Badges are for exceptions.
  const isBadge = (el, row) => {
    const t = text(el), r = rect(el), s = style(el);
    if (!t || t.length > 26 || words(t) > 3 || /[€$£¥]\s?\d|\d\s?[€$£¥]/.test(t) || r.height > (innerWidth < 700 ? 60 : 36) || r.width > rect(row).width * 0.5) return false;
    if (Math.abs(r.width - r.height) < 4 && t.length <= 3) return false; // avatar initials
    const hit = el.closest(INTERACTIVE);
    if (hit && !hit.contains(row) && row.contains(hit)) return false;
    const filled = solid(s.backgroundColor) && s.backgroundColor !== style(row).backgroundColor;
    const outlined = ['Top', 'Right', 'Bottom', 'Left'].every((d) => parseFloat(s[`border${d}Width`]) > 0 && s[`border${d}Style`] !== 'none');
    return (filled || outlined) && parseFloat(s.borderTopLeftRadius) >= 3;
  };
  for (const rows of lists) {
    const tagged = rows.map((row) => [...row.querySelectorAll('*')].filter((el) => visible(el) && isBadge(el, row))).map((b) => b.filter((x) => !b.some((o) => o !== x && o.contains(x))));
    const have = tagged.filter((b) => b.length).length;
    if (have < 3 || have / rows.length < 0.5) continue;
    const tally = {};
    for (const b of tagged.flat()) tally[text(b)] = (tally[text(b)] || 0) + 1;
    const mix = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} ×${n}`).join(', ');
    const status = Object.values(tally).some((n) => n > 1); // all different means it is data, such as a role
    add(6, status ? 'high' : 'review', `${have} of ${rows.length} rows carry a badge (${mix})`, tagged.flat());
  }

  // 7. Images with no reserved space. Measured shifts come from the watcher.
  const loose = seen.concat(all.filter((el) => el.tagName === 'IMG' && !visible(el))).filter((el, i, a) => {
    if (el.tagName !== 'IMG' || a.indexOf(el) !== i || (el.complete && rect(el).height < 40)) return false;
    const s = style(el), p = el.parentElement ? style(el.parentElement) : null;
    return !(el.getAttribute('width') && el.getAttribute('height')) && s.aspectRatio === 'auto' && (!p || p.aspectRatio === 'auto') && !/absolute|fixed/.test(s.position);
  });
  if (loose.length) add(7, 'review', 'Image with no width/height or aspect-ratio', loose);

  // 8. Full row clickable: probe real hit targets instead of trusting the markup.
  const VIEW = /^(view|open|details?|see|show|more|manage|go to|visit|read)\b|^[→›»>]$/i;
  const keep = [scrollX, scrollY], inner = seen.filter((el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1).map((el) => [el, el.scrollLeft, el.scrollTop]), clickable = [];
  for (const rows of lists) {
    const probe = rows.slice(0, 3).map((row) => {
      const selfAct = row.matches(ACTION) || !!row.closest(ACTION) || row.hasAttribute('onclick')
        || (style(row).cursor === 'pointer' && (!row.parentElement || style(row.parentElement).cursor !== 'pointer'));
      const acts = [...row.querySelectorAll(ACTION)].filter(visible);
      if (selfAct) return { covered: 1, acts: acts.length ? acts : [row] };
      row.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = rect(row);
      let hit = 0, n = 0;
      for (let i = 1; i <= 11; i++) for (const f of [0.25, 0.5, 0.75]) {
        const el = document.elementFromPoint(r.left + (r.width * i) / 12, r.top + r.height * f);
        if (!el || !row.contains(el)) continue;
        n++;
        if (el.closest(INTERACTIVE) || style(el).cursor === 'pointer') hit++;
      }
      return { covered: n ? hit / n : 1, acts };
    });
    if (!probe.every((p) => p.acts.length)) continue;
    const covered = probe.reduce((s, p) => s + p.covered, 0) / probe.length;
    if (covered >= 0.6) { clickable.push(rows); continue; }
    const named = probe.every((p) => p.acts.some((a) => VIEW.test(text(a) || a.getAttribute('aria-label') || '')));
    const links = probe.every((p) => new Set(p.acts.filter((a) => a.href).map((a) => a.href)).size === 1);
    if (named || links) add(8, named ? 'high' : 'review', `${covered < 0.05 ? 'Under 5' : 'Only ' + Math.round(covered * 100)}% of each row responds to a click`, rows);
  }
  for (const [el, left, top] of inner) if (el.scrollLeft !== left || el.scrollTop !== top) el.scrollTo({ left, top, behavior: 'instant' });
  scrollTo({ left: keep[0], top: keep[1], behavior: 'instant' });

  // 9. The one convention from the video that can be measured: the total sits with the pay button.
  const pay = buttons.find((b) => /^(place order|pay\b|buy now|complete (order|purchase)|confirm (order|and pay))/i.test(text(b)));
  const total = pay && seen.find((el) => leaf(el) && /^(order )?total\b/i.test(text(el)));
  if (total) {
    const a = rect(total), b = rect(pay);
    const between = seen.filter((el) => el.matches('input,select,textarea,[role="combobox"]') && rect(el).top > a.bottom && rect(el).bottom < b.top);
    if (between.length) add(9, 'high', `${between.length} fields separate the total from "${text(pay)}"`, [total, pay]);
  }

  // ---------- Part 2 of the videos: rules 11 to 20 ----------
  const paints = (css) => css.match(/(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^()]*\)/gi) || [];
  const hue = (c) => {
    const { r, g, b } = rgba(c), max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (!d) return 0;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };
  const hueGap = (a, b) => { const d = Math.abs(hue(a) - hue(b)); return Math.min(d, 360 - d); };
  const light = (c) => {
    const f = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), { r, g, b } = rgba(c);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const surface = (el) => { for (let n = el.parentElement; n; n = n.parentElement) if (rgba(style(n).backgroundColor).a > 0.9) return style(n).backgroundColor; return 'rgb(255,255,255)'; };
  const inRow = (el) => lists.some((rows) => rows.some((r) => r !== el && r.contains(el)));
  const talk = seen.filter((el) => own(el) && !el.closest('svg,pre,code,kbd,samp,textarea,blockquote,q,[class*="testimonial" i],[contenteditable="true"]')); // other people's words are not ours to edit
  const quote = (els) => [...new Set(els.map((el) => `"${text(el).slice(0, 40)}"`))].slice(0, 4).join(', ');

  // 11. Glows and gradients.
  const lit = { 'Gradient text': [], 'Multicolor gradient': [], 'Colored glow': [], 'Blurred color blob': [] };
  for (const el of seen) {
    if (el.closest('svg,canvas,[class*="skeleton" i],[class*="shimmer" i]')) continue;
    const s = style(el), r = rect(el);
    if (/gradient\(/.test(s.backgroundImage)) {
      const stops = paints(s.backgroundImage).filter((c) => chroma(c) > 40);
      if (/text/.test(s.webkitBackgroundClip + s.backgroundClip)) lit['Gradient text'].push(el);
      else if (r.width * r.height > 900 && stops.some((a) => stops.some((b) => hueGap(a, b) > 18))) lit['Multicolor gradient'].push(el);
    }
    const halo = [...(s.boxShadow + ', ' + s.textShadow).matchAll(/((?:rgba?|oklch|oklab|color)\([^()]*\)) -?[\d.]+px -?[\d.]+px ([\d.]+)px/g)];
    if (halo.some(([, c, blur]) => +blur >= 10 && chroma(c) > 40)) lit['Colored glow'].push(el);
    const blur = s.filter.match(/blur\(([\d.]+)px\)/);
    if (blur && +blur[1] >= 24 && (chroma(s.backgroundColor) > 40 || /gradient/.test(s.backgroundImage))) lit['Blurred color blob'].push(el);
  }
  for (const [what, els] of Object.entries(lit)) for (const g of group(els)) add(11, 'high', what, g);

  // 12 and 22. Emoji as icons, and the sparkles icon in all its forms.
  const EMOJI = /(?:(?!\p{Regional_Indicator})\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)/u;
  const LEAD = new RegExp('^' + EMOJI.source, 'u');
  const STAR = /[✨✦✧⟡✴❇]/u;
  const SPARK_PATH = /^M(9\.937 15\.5|11\.017 2\.814|9\.813 15\.904|19 9l1\.25-2\.75)/i; // Lucide old and new, Heroicons, Material
  const emoji = talk.filter((el) => EMOJI.test(own(el).replace(/[✨✦✧⟡✴❇]/gu, '')));
  const lead = emoji.filter((el) => LEAD.test(own(el).replace(/[✨✦✧⟡✴❇]/gu, '')) && (words(own(el)) <= 8 || inRow(el)));
  for (const g of group(lead)) add(12, 'high', `Emoji used as an icon (${[...new Set(g.map((el) => own(el).match(EMOJI)?.[0]))].slice(0, 6).join(' ')})`, g);
  for (const g of group(emoji.filter((el) => !lead.includes(el)))) add(12, 'review', 'Emoji inside text', g);
  const aiStarSvg = (el) => {
    if (el.tagName !== 'svg') return false;
    const r = rect(el);
    if (r.width > 40 || r.height > 40) return false;
    if (/sparkle|magic|wand/i.test(el.querySelector('title')?.textContent || '')) return true;
    const btn = el.closest('button,a,[role="button"]');
    if (!btn || !/\b(summarize|improve|shorten|rewrite|generate|ask ai|enhance)\b/i.test(text(btn))) return false;
    const d = [...el.querySelectorAll('path')].map((p) => p.getAttribute('d') || '').join(' ');
    return el.querySelectorAll('path,polygon').length >= 2 || /[QqCc].*[QqCc].*[QqCc].*[QqCc]/.test(d);
  };
  const sparks = seen.filter((el) => (own(el) && STAR.test(own(el))) || /^auto_awesome$/.test(own(el))
    || (el.matches('svg,i,img,span') && /sparkle|magic-?wand|wand-?magic|auto-?awesome/i.test(`${el.getAttribute('class')} ${el.getAttribute('data-icon')} ${el.getAttribute('data-lucide')} ${el.getAttribute('aria-label')} ${el.getAttribute('src')}`))
    || (el.tagName === 'svg' && ([...el.querySelectorAll('path')].some((p) => SPARK_PATH.test(p.getAttribute('d') || '')) || /sparkle/i.test(el.querySelector('use')?.getAttribute('href') || '') || aiStarSvg(el))));
  if (sparks.length) add(22, 'high', 'Sparkles icon', sparks.map((el) => el.closest('button,a') || el));

  // 13. Live dots.
  const looping = new Set((document.getAnimations?.() || []).filter((a) => a.effect?.getTiming().iterations === Infinity).map((a) => a.effect.target));
  const small = (el, max) => { const r = rect(el); return r.width >= 4 && r.width <= max && Math.abs(r.width - r.height) <= 2 && !text(el); };
  const dots = seen.filter((el) => small(el, 16) && !el.closest('svg') && parseFloat(style(el).borderTopLeftRadius) >= rect(el).width * 0.4 && chroma(style(el).backgroundColor) > 50);
  const holders = (els) => [...new Set(els.map((d) => { const p = d.parentElement; return p && small(p, 48) ? p : d; }))];
  const pulsing = holders(dots.filter((d) => looping.has(d) || [...d.children].some((c) => looping.has(c)) || [...(d.parentElement?.children || [])].some((c) => c !== d && looping.has(c) && small(c, 48))));
  if (pulsing.length > 1) add(13, 'high', `${pulsing.length} pulsing dots. Only what is happening now may pulse`, pulsing);
  else if (pulsing.length) add(13, 'review', 'Pulsing dot. Is this fed by live data?', pulsing);
  for (const rows of lists) {
    const have = rows.map((r) => dots.find((d) => r.contains(d))).filter(Boolean);
    if (have.length >= 3 && have.length >= rows.length * 0.8 && !have.some((d) => pulsing.some((p) => p.contains(d))) && new Set(have.map((d) => style(d).backgroundColor)).size === 1) add(13, 'high', 'The same colored dot on every row', have);
  }

  // 14. Eyebrow labels: a small tracked, capital or pill label directly above a heading.
  for (const h of seen.filter((el) => el.matches('h1,h2,h3') && text(el))) {
    let prev = h.previousElementSibling;
    for (let p = h.parentElement; !prev && p && p.firstElementChild?.contains(h) && !p.matches('main,section,article,li,body'); p = p.parentElement) prev = p.previousElementSibling;
    if (!prev || !visible(prev) || prev.matches('nav,header,ol,ul,time,h1,h2,h3') || prev.closest('nav') || prev.querySelector('a[href],button,input,time')) continue;
    const [first, ...more] = leaves(prev);
    if (!first || more.length || words(text(first)) > 6 || /^step \d|\d{4}|^\d+ (min|hour|day)/i.test(text(first))) continue;
    const s = style(first), size = parseFloat(s.fontSize), big = parseFloat(style(h).fontSize);
    const shape = [first, first.parentElement, prev].some((n) => n && prev.contains(n) && parseFloat(style(n).borderTopLeftRadius) >= 8 && (solid(style(n).backgroundColor) || parseFloat(style(n).borderTopWidth) > 0));
    const spaced = parseFloat(s.letterSpacing) >= size * 0.04, caps = s.textTransform === 'uppercase' || (/[A-Z]{3}/.test(text(first)) && text(first) === text(first).toUpperCase());
    if (size > 18 || size > big * 0.75 || rect(prev).bottom > rect(h).top + 4 || rect(h).top - rect(prev).bottom > 48) continue;
    if (shape || spaced || caps) add(14, 'high', `Label above the heading "${text(h).slice(0, 40)}"`, prev);
  }

  // 15. Scrollbars. The page's own bar is hidden for the photograph, so only inner ones are measured here.
  for (const el of seen) {
    if (el === document.body || el === document.documentElement || el.matches('textarea,select')) continue;
    const s = style(el);
    const wide = el.offsetWidth - el.clientWidth - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth);
    const tall = el.offsetHeight - el.clientHeight - parseFloat(s.borderTopWidth) - parseFloat(s.borderBottomWidth);
    const styled = s.scrollbarWidth !== 'auto' || s.scrollbarColor !== 'auto' || !/^(auto|)$/.test(style(el, '::-webkit-scrollbar').width);
    if (/scroll/.test(s.overflowY) && wide > 3 && el.scrollHeight <= el.clientHeight + 1) add(15, 'high', 'Scrollbar shown with nothing to scroll', el);
    else if (/auto|scroll/.test(s.overflowY) && wide >= 11 && !styled) add(15, 'high', `Default scrollbar takes ${Math.round(wide)}px from the content`, el);
    else if (/auto/.test(s.overflowY) && wide > 3 && s.scrollbarGutter === 'auto') add(15, 'review', 'Scrollbar has no reserved space, so content moves when it appears', el);
    if (/auto|scroll/.test(s.overflowX) && tall > 3 && !el.matches('pre,table') && !el.querySelector('table,pre') && el.scrollWidth <= el.clientWidth + 20) add(15, 'high', 'Sideways scrollbar over a few pixels', el);
  }
  const rootWidth = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > rootWidth + 2 && !/hidden|clip/.test(style(document.documentElement).overflowX + style(document.body).overflowX)) {
    const out = seen.filter((el) => rect(el).right > rootWidth + 2 && style(el).position !== 'fixed' && ![...el.children].some((c) => rect(c).right > rootWidth + 2));
    add(15, 'high', `The page scrolls sideways by ${document.documentElement.scrollWidth - rootWidth}px`, out.slice(0, 3));
  }
  const ground = [document.body, document.documentElement].map((el) => style(el).backgroundColor).find(solid);
  if (ground && light(ground) < 0.08 && !/dark/.test(style(document.documentElement).colorScheme) && style(document.documentElement).scrollbarColor === 'auto') add(15, 'review', 'Dark page without color-scheme: dark, so it gets a light scrollbar', []);

  // 16. Buttons name the action.
  const VAGUE = /^(submit|ok(ay)?|yes|no|confirm|proceed|go|done|apply|click here|here|process|execute|enter)[!.→ ]*$/i;
  for (const el of buttons) { const t = text(el) || el.value; if (VAGUE.test(t)) add(16, 'high', `Button "${t}" does not name its action`, el); }
  const mute = seen.filter((el) => el.matches('button,[role="button"]') && !text(el) && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !el.title && !el.querySelector('img[alt]:not([alt=""]),svg title,[aria-label]'));
  for (const g of group(mute)) add(16, 'high', 'Icon button with no name', g);

  // 17. Font sizes.
  const sizes = new Map();
  for (const el of talk) {
    if (el.closest('sup,sub,[aria-hidden="true"]') || !/[\p{L}\p{N}]/u.test(own(el))) continue;
    const k = Math.round(parseFloat(style(el).fontSize) * 2) / 2;
    sizes.set(k, [...(sizes.get(k) || []), el]);
  }
  const scale = [...sizes].sort((a, b) => b[0] - a[0]);
  const near = scale.filter(([k], i) => i && scale[i - 1][0] - k <= 1).map(([k]) => k);
  if (scale.length >= 5 || near.length) {
    const spread = scale.map(([k, els]) => `${k}px ×${els.length}`).join(', ');
    add(17, scale.length >= 7 ? 'high' : 'review', `${scale.length} font sizes (${spread})${near.length ? `. Within 1px of a neighbor: ${near.join(', ')}` : ''}`, scale.map(([, els]) => els[0]));
  }

  // 18. Unusual characters.
  const ODD = /[¶§†‡※❖◆◇▸►▪•·|→»]/u;
  const marks = { ornament: [], dash: [], dots: [], quotes: [] };
  const names = new Set(buttons.map((b) => (text(b) || b.value).toLowerCase()));
  for (const el of talk) {
    const t = own(el);
    if (el.closest('[class*="legal" i],[class*="breadcrumb" i],nav')) continue;
    if (/[¶§†‡※❖◆◇]/u.test(t) || (/^[▸►▪•·→»|]\s*\p{L}/u.test(t) && ODD.test(t))) marks.ornament.push(el);
    if (words(text(el)) > 40) continue; // an article, not interface copy
    if (/\S\s*—\s*\S|\s–\s\p{L}/u.test(t)) marks.dash.push(el);
    if (/(…|\.\.\.)\s*[\p{L}\p{N}]/u.test(t)) marks.dots.push(el);
    if ([...text(el).matchAll(/[“"‘]([^”"’]{1,30})[”"’]/g)].some((m) => names.has(m[1].toLowerCase()) || /\b(click|press|tap|choose|select|hit|open|under|go to)\s*$/i.test(text(el).slice(0, m.index)))) marks.quotes.push(el);
  }
  if (marks.ornament.length) add(18, 'high', `Ornament characters in text: ${quote(marks.ornament)}`, marks.ornament);
  if (marks.dash.length) add(18, marks.dash.filter((el) => words(text(el)) <= 25).length > 1 ? 'high' : 'review', `Dash joining two thoughts: ${quote(marks.dash)}`, marks.dash);
  if (marks.quotes.length) add(18, 'review', `Quote marks around the name of a control: ${quote(marks.quotes)}`, marks.quotes);
  if (marks.dots.length) add(18, 'review', `Dots joining two thoughts: ${quote(marks.dots)}`, marks.dots);

  // 19. Numbers that need a source. Nobody can measure the truth from outside, so this never says "high".
  const CLAIM = /\b(trusted|loved|used|chosen) by\b.*\d|\b\d[\d,.]*\s*[km]?\+?\s*(happy|satisfied|active|delighted) \p{L}+|\bhappy (customers|users|clients)\b|\d(\.\d+)?\s*[x×] (faster|more|better|cheaper|quicker)\b|\b99\.\d+%|\b\d(\.\d)?\s*\/\s*5\b|\b\d+% (faster|less|more|fewer|better|increase|reduction)\b/iu;
  const BOAST = /^\d[\d,.]*\s*[km]?\+$|^\d+(\.\d+)?\s*[x×]$|^99(\.\d+)?%$/i;
  const claims = talk.filter((el) => CLAIM.test(own(el)) || BOAST.test(own(el)));
  if (claims.length) add(19, 'review', `Claims that need a source: ${quote(claims)}`, claims);

  // 20. Reuse components: one kind of control for one kind of choice, one button shape.
  const kindOf = (el) => {
    const r = rect(el), pair = (t) => /^(on|off|yes|no|enabled?|disabled?|true|false)$/i.test(t);
    if (el.matches('[role="switch"]')) return 'switch';
    if (el.matches('input[type="checkbox"]')) return (style(el).appearance === 'none' && r.width >= r.height * 1.4) || el.closest('[class*="switch" i],[class*="toggle" i]') ? 'switch' : 'checkbox';
    if (el.matches('[role="checkbox"]')) return 'checkbox';
    if (el.matches('select') && el.options.length === 2 && [...el.options].every((o) => pair(o.text.trim()))) return 'dropdown';
    const kids = [...el.children].filter(visible);
    if (kids.length === 2 && kids.every((k) => pair(text(k)))) return 'two buttons';
    return null;
  };
  for (const parent of seen) {
    const found = [...parent.children].filter(visible).map((row) => [row, ...row.querySelectorAll('*')].find((el) => visible(el) && kindOf(el))).filter(Boolean);
    if (found.length < 2) continue;
    const kinds = [...new Set(found.map(kindOf))];
    if (kinds.length > 1) { add(20, 'high', `${kinds.length} kinds of control for the same on/off choice (${kinds.join(', ')})`, found); break; }
  }
  const shapes = new Map();
  for (const b of buttons) {
    const s = style(b), r = rect(b);
    if (b.closest('nav') || !text(b) || !(solid(s.backgroundColor) || parseFloat(s.borderTopWidth) > 0)) continue;
    const radius = parseFloat(s.borderTopLeftRadius);
    const k = radius >= r.height / 2 - 1 ? 'pill' : `${Math.round(radius)}px`;
    shapes.set(k, [...(shapes.get(k) || []), b]);
  }
  if (shapes.size > 2) add(20, 'review', `Buttons come in ${shapes.size} corner shapes (${[...shapes].map(([k, b]) => `${k} ×${b.length}`).join(', ')})`, [...shapes.values()].map((b) => b[0]));

  // ---------- Part 3 of the videos: rules 21 to 30 ----------
  // 21. Drawings standing in for photos.
  const art = seen.filter((el) => {
    const r = rect(el);
    if (r.width < 90 || r.height < 56 || el.closest('[class*="chart" i],[class*="graph" i],[class*="map" i],[class*="logo" i]')) return false;
    if (el.tagName === 'svg') return !el.querySelector('text,foreignObject') && el.querySelectorAll('path,circle,rect,ellipse,polygon').length >= 2 && !!(el.querySelector('linearGradient,radialGradient') || new Set([...el.querySelectorAll('[fill]')].map((n) => n.getAttribute('fill'))).size >= 3);
    if (el.tagName === 'IMG') return /\.svg($|\?)|^data:image\/svg/i.test(el.currentSrc || el.src);
    return !text(el) && !el.children.length && /gradient\(/.test(style(el).backgroundImage) && !/url\(/.test(style(el).backgroundImage) && !el.closest('[class*="skeleton" i]');
  });
  const inLists = art.filter(inRow);
  if (inLists.length >= 2) add(21, 'high', 'Drawn or gradient images where each item needs its own photo', inLists);
  for (const el of art.filter((x) => !inLists.includes(x) && rect(x).height >= 120)) add(21, 'review', 'Large drawing. Does this place promise a photo?', el);

  // 23. Dates and numbers in one format.
  const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december)';
  const DATES = [
    ['2027-01-06', /\b\d{4}-\d{2}-\d{2}\b/], ['01/05/27', /(^|\s)\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/], ['7th of January', new RegExp(`\\b\\d{1,2}(st|nd|rd|th)( of)? ${MON}\\b|\\b${MON} \\d{1,2}(st|nd|rd|th)\\b`, 'i')],
    ['Jan 4, 2027', new RegExp(`\\b${MON}\\.? \\d{1,2}, \\d{4}\\b`, 'i')], ['Jan 4', new RegExp(`\\b${MON}\\.? \\d{1,2}\\b(?!, \\d{4})`, 'i')],
    ['4 Jan 2027', new RegExp(`\\b\\d{1,2} ${MON}\\.?,? \\d{4}\\b`, 'i')], ['4 Jan', new RegExp(`\\b\\d{1,2} ${MON}\\b(?!\\.?,? \\d{4})`, 'i')],
  ];
  const recent = /^(\d{1,2}[:.]\d{2}( ?[ap]m)?|today|yesterday|tomorrow|(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?|\d+ ?(s|m|h|d|w|min|sec|hours?|days?|weeks?|minutes?)( ago)?|just now)$/i;
  const dateKind = (t) => DATES.find(([, re]) => re.test(t))?.[0] || (recent.test(t) ? 'recent' : null);
  const moneyKind = (t) => {
    const m = t.match(/^[-+]?(?:([$€£¥]|[A-Z]{3})(\s?))?(\d[\d.,\s]*?)(\s?(?:k|m|bn))?(?:(\s?)([$€£¥]|[A-Z]{3}))?$/i);
    if (!m || !(m[1] || m[6])) return null;
    return [m[1] ? `${m[1]}${m[2]}` : '', /\d{4}/.test(m[3]) ? '1234' : '1', /[.,]\d{2}$/.test(m[3]) ? '.00' : '', m[4] ? 'k' : '', m[6] ? `${m[5]}${m[6]}` : ''].join('');
  };
  const columns = lists.flatMap((rows) => {
    const cells = rows.map((r) => leaves(r));
    return Array.from({ length: Math.max(...cells.map((c) => c.length)) }, (_, i) => cells.map((c) => c[i]).filter(Boolean));
  });
  const settled = new Set();
  for (const col of columns) {
    for (const [what, kindIn] of [['date', dateKind], ['amount', moneyKind]]) {
      const hits = col.map((el) => [el, kindIn(text(el))]).filter(([, k]) => k);
      hits.forEach(([el]) => settled.add(el));
      const kinds = new Set(hits.map(([, k]) => k));
      // Time today, weekday, then a date is how message lists work, so "recent" may join one short date format.
      if (kinds.has('recent') && ![...kinds].some((k) => /\d{4}|\//.test(k))) kinds.delete('recent');
      if (hits.length >= 2 && kinds.size > 1) add(23, 'high', `${kinds.size} ${what} formats in one column: ${quote(hits.map(([el]) => el))}`, hits.map(([el]) => el));
    }
  }
  const loose23 = talk.filter((el) => !settled.has(el) && words(text(el)) <= 12).map((el) => [el, dateKind(text(el))]).filter(([, k]) => k && k !== 'recent');
  const long = new Set(loose23.map(([, k]) => k));
  if (long.size > 2) add(23, 'review', `${long.size} date formats on the page: ${quote(loose23.map(([el]) => el))}`, loose23.map(([el]) => el));

  // 24. Color only for meaning.
  const colorOf = (el) => {
    const s = style(el), out = [];
    if (solid(s.backgroundColor) && chroma(s.backgroundColor) > 14) out.push(['fill', Math.round(hue(s.backgroundColor) / 30) % 12]);
    if (own(el) && chroma(s.color) > 60) out.push(['text', Math.round(hue(s.color) / 30) % 12]);
    return out;
  };
  const rainbow = [];
  for (const rows of lists) {
    const slots = new Map();
    for (const row of rows) {
      const where = (n) => { const bits = []; for (; n !== row; n = n.parentElement) bits.push(n.tagName + [...n.parentElement.children].indexOf(n)); return bits.join('<'); };
      for (const el of row.querySelectorAll('*')) {
        if (!visible(el) || el.closest('svg,img,canvas,[class*="chart" i]')) continue;
        for (const [kind, h] of colorOf(el)) { const k = kind + where(el); slots.set(k, [...(slots.get(k) || []), [el, h]]); }
      }
    }
    for (const hits of slots.values()) {
      const texts = hits.map(([el]) => text(el));
      const repeats = texts[0] && new Set(texts).size < texts.length; // the same word with the same color is a status, see rule 6
      if (new Set(hits.map(([, h]) => h)).size >= 3 && !repeats) rainbow.push(...hits.map(([el]) => el));
    }
  }
  if (rainbow.length) add(24, 'high', 'Colors change from row to row without a meaning', rainbow);
  const hues = new Map();
  for (const el of seen) if (!el.closest('svg,img,canvas')) for (const [, h] of colorOf(el)) hues.set(h, [...(hues.get(h) || []), el]);
  if (hues.size >= 5 && !rainbow.length) add(24, 'review', `${hues.size} different hues in the interface`, [...hues.values()].map((els) => els[0]));

  // 26. One primary button per view.
  const open = dialogs.at(-1);
  const strong = new Map();
  for (const b of buttons) {
    const s = style(b);
    if (b.closest('nav,footer,[role="tablist"],body > header,[class*="cookie" i],[id*="cookie" i],[class*="consent" i],[id*="consent" i]') || b.matches('[aria-pressed],[aria-selected],[role="tab"],:disabled') || (open && !open.contains(b))) continue;
    if (!solid(s.backgroundColor) || contrast(s.backgroundColor, surface(b)) < 3) continue;
    let pinned = false;
    for (let n = b; n && n !== open; n = n.parentElement) if (style(n).position === 'fixed') pinned = true; // cookie banners, chat bubbles
    if (pinned) continue;
    const k = inRow(b) ? s.backgroundColor + ' row' : 'view';
    strong.set(k, [...(strong.get(k) || []), b]);
  }
  for (const [k, els] of strong) {
    if (k.endsWith(' row')) { if (els.length >= 3) add(26, 'review', `${els.length} rows each have a primary button`, els); continue; }
    if (new Set(els.map(text)).size < 2) continue;
    const ys = els.map((b) => rect(b).top), close = Math.max(...ys) - Math.min(...ys) < innerHeight;
    add(26, close ? 'high' : 'review', `${els.length} buttons look primary: ${quote(els)}`, els);
  }

  // 27. AI words.
  const SURE = /\b(seamless(ly)?|effortless(ly)?|supercharg(e|es|ed|ing)|game.?chang(er|ing)|cutting.edge|revolutioni[sz]\w+|next.generation|world.class|best.in.class|state.of.the.art|unleash\w*|empower\w*|elevat(e|es|ing)|reimagin\w+|delv(e|es|ing)|unlock(s|ing)? (your|the|new|effortless|seamless|powerful|insights?|growth|potential)|harness(ing)? the|take .{1,24} to the next level|holistic|synerg\w+|tapestry)\b/i;
  const MAYBE = /\b(streamlin\w+|robust|leverag\w+|transform(s|ing)? (your|the|how)|powerful|intuitive|innovative|solutions?|journey|crafted|curated|actionable insights|ever.evolving|landscape|smart(er)?)\b/i;
  const fluffy = talk.filter((el) => SURE.test(own(el))), maybe = talk.filter((el) => !fluffy.includes(el) && MAYBE.test(own(el)));
  const which = (els, re) => [...new Set(els.map((el) => own(el).match(re)[0].toLowerCase()))].slice(0, 8).join(', ');
  const prose = (el) => words(text(el)) > 40; // in an article the word may be meant literally
  const inUi = fluffy.filter((el) => !prose(el)), inText = fluffy.filter(prose);
  if (inUi.length) add(27, 'high', `AI words: ${which(inUi, SURE)}`, inUi);
  if (inText.length) add(27, 'review', `AI words in running text: ${which(inText, SURE)}`, inText);
  if (maybe.length) add(27, 'review', `Often filler: ${which(maybe, MAYBE)}`, maybe);

  // 28. Fewer borders.
  const boxed = seen.filter((el) => {
    if (el.matches('input,select,textarea,button,td,th,tr,table,img,video,iframe,a[class*="btn" i],[role="switch"],[role="combobox"]') || el.closest('svg')) return false;
    const r = rect(el), s = style(el);
    if (r.width < 30 || r.height < 16) return false;
    return ['Top', 'Right', 'Bottom', 'Left'].every((d) => parseFloat(s[`border${d}Width`]) > 0 && s[`border${d}Style`] !== 'none' && rgba(s[`border${d}Color`]).a > 0.04) || /\) 0px 0px 0px [12]px(,|$)/.test(s.boxShadow);
  });
  const box28 = new Set(boxed);
  const depth = (el) => { let n = 1; for (let p = el.parentElement; p; p = p.parentElement) if (box28.has(p)) n++; return n; };
  const deep = boxed.map((el) => [el, depth(el)]).filter(([, d]) => d > 1);
  const most = Math.max(0, ...deep.map(([, d]) => d));
  if (most >= 3) add(28, 'high', `Boxes inside boxes, ${most} deep (${boxed.length} outlined boxes)`, deep.map(([el]) => el));
  else if (deep.length >= 3) add(28, 'review', `${deep.length} outlined boxes inside another outlined box`, deep.map(([el]) => el));

  // 30. Align everything: edges that miss the shared line by a few pixels.
  const FIELD = 'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]),select,textarea,[role="combobox"]';
  // An input without a border of its own sits in a wrapper that draws the visible box, for example around a search icon.
  const drawn = (el) => {
    const box = (n) => { const q = style(n); return (parseFloat(q.borderTopWidth) > 0 && solid(q.borderTopColor)) || /inset|0px 0px 0px [1-9]/.test(q.boxShadow); };
    if (!el.matches(FIELD) || box(el)) return el;
    for (let n = el.parentElement, i = 0; n && i < 4; n = n.parentElement, i++) if (box(n)) return rect(n).height < rect(el).height + 40 ? n : el;
    return solid(style(el).backgroundColor) ? el : null; // an invisible layer, for example over highlighted text
  };
  const scopes = [...new Set([...seen.filter((el) => el.matches('form,dialog[open],[role="dialog"],fieldset')), ...seen.filter((el) => el.matches(FIELD)).map((el) => el.closest('form,dialog,[role="dialog"],main,section,article') || document.body)])];
  const done30 = new Set();
  for (const scope of scopes) {
    const items = [...scope.querySelectorAll(`h1,h2,h3,h4,label,legend,button,[role="button"],${FIELD}`)].filter((el) => visible(el) && drawn(el) && !inRow(el) && !el.closest('li,td,[role="listitem"],[role="row"],[role="listbox"],[role="tablist"]') && !done30.has(el));
    // Only what starts a line: nothing else from the scope sits to its left at the same height.
    const starts = items.filter((el) => { const a = rect(drawn(el)); return !items.some((o) => { const b = rect(o); return o !== el && !o.contains(el) && !el.contains(o) && b.right <= a.left + 1 && b.top < a.bottom - 2 && b.bottom > a.top + 2; }); });
    const own30 = starts.filter((el) => !/center|right|end/.test(style(el.parentElement).justifyContent + style(el.parentElement).textAlign));
    const mode = (vals) => { const n = {}; for (const v of vals) n[Math.round(v)] = (n[Math.round(v)] || 0) + 1; const [v, c] = Object.entries(n).sort((a, b) => b[1] - a[1])[0] || []; return { v: +v, c }; };
    if (own30.length >= 3) {
      const line = mode(own30.map((el) => rect(drawn(el)).left));
      const off = own30.filter((el) => { const d = Math.abs(rect(drawn(el)).left - line.v); return d > 1.5 && d <= 28; });
      if (off.length) { off.forEach((el) => done30.add(el)); add(30, 'high', `${off.length} left edges miss the shared line by ${[...new Set(off.map((el) => Math.round(Math.abs(rect(drawn(el)).left - line.v))))].join(', ')}px`, off); }
    }
    const fields = starts.filter((el) => el.matches(FIELD) && !el.matches('textarea'));
    for (const [what, get, max] of [['heights', (el) => rect(drawn(el)).height, 16], ['right edges', (el) => rect(drawn(el)).right, 28]]) {
      const vals = fields.map((el) => Math.round(get(el)));
      const odd = vals.filter((v, i) => vals.some((o) => Math.abs(o - v) > 1.5 && Math.abs(o - v) <= max));
      if (odd.length) add(30, 'high', `Fields have different ${what} (${[...new Set(vals)].join(', ')}px)`, fields);
    }
  }
  for (const rows of lists) {
    const lefts = rows.map((r) => {
      const l = leaves(r)[0], s = style(l), range = document.createRange();
      range.selectNodeContents(l);
      const p = l.parentElement === r ? s : style(l.parentElement);
      const centered = /center|right|end/.test(s.textAlign + s.justifyContent + s.justifyItems + p.justifyContent + p.justifyItems); // initials in an avatar
      return [l, (!centered ? range : l.parentElement === r ? l : l.parentElement).getBoundingClientRect().left];
    });
    if (new Set(rows.map((r) => Math.round(rect(r).left))).size > 1) continue; // a grid
    const off = lefts.filter(([, x]) => { const d = Math.abs(x - lefts[0][1]); return d > 1.5 && d <= 12; });
    if (off.length) add(30, 'review', 'Rows start at slightly different positions', off.map(([l]) => l));
  }

  // For rule 25: lists whose rows can be clicked. The mouse is moved from outside the page.
  const hover = clickable.filter((rows) => rows.every((r) => !r.matches('nav,section,aside,header,footer,article') && rect(r).height <= 160 && r.querySelectorAll(ACTION).length <= 4)).slice(0, 5).map((rows, n) => { const i = Math.min(1, rows.length - 1); rows[i].setAttribute('data-unslop-hover', n); return { selector: path(rows[i]), box: place(rows[i]) }; });

  // For rule 29: the content column is the closest box around the first heading that holds most of the page's text.
  const column = () => {
    const root = seen.find((el) => el.matches('main,[role="main"]')) || document.body;
    const inside = (el) => !el.closest('nav,aside,footer,body > header,dialog,[role="dialog"]');
    const all29 = leaves(root).filter(inside), total29 = all29.reduce((n, el) => n + text(el).length, 0);
    let box = all29.find((el) => el.matches('h1,h2') || el.closest('h1,h2')) || all29[0];
    if (!box) return null;
    while (box !== root && all29.filter((el) => box.contains(el)).reduce((n, el) => n + text(el).length, 0) < total29 * 0.8) box = box.parentElement;
    const r = rect(box), s = style(box);
    return { selector: path(box) || 'body', left: Math.round(r.left + parseFloat(s.paddingLeft)), right: Math.round(r.right - parseFloat(s.paddingRight)), title: text(all29.find((el) => el.closest('h1,h2')) || all29[0]).slice(0, 40) };
  };

  // One line for the same question asked many times.
  for (const f of [...findings]) {
    const same = findings.filter((o) => o.rule === f.rule && o.confidence === f.confidence && o.message === f.message);
    if (same.length < 4 || same[0] !== f) continue;
    f.count = same.reduce((n, o) => n + o.count, 0);
    f.boxes = same.flatMap((o) => o.boxes).slice(0, 12);
    f.also = same.slice(1, 6).map((o) => o.text || o.selector);
    for (const o of same.slice(1)) findings.splice(findings.indexOf(o), 1);
  }

  const inventory = (els) => [...new Set(els.map((el) => text(el) || el.value))].slice(0, 60);
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;top:0;left:0;width:60px;height:60px;overflow-y:scroll;visibility:hidden';
  document.body.append(probe);
  const barWidth = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return {
    findings,
    barWidth,
    wrapped: seen.filter((el) => el.matches('button,a,span,b,strong,small,td,label,[role="button"]') && !el.closest('p,h1,h2,h3,h4,blockquote,svg') && own(el) && words(text(el)) <= 3 && text(el).length <= 26).filter((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const lines = [...range.getClientRects()].filter((r) => r.width > 1).sort((a, b) => a.top - b.top);
      return lines.length > 1 && lines.at(-1).top >= lines[0].bottom - 2 && !el.querySelector('br') && ![...el.children].some((c) => /block|flex|grid/.test(style(c).display));
    }).map((el) => text(el)),
    hover,
    column: column(),
    fontSizes: scale.map(([k]) => k),
    copy: { headings: inventory(headings), buttons: inventory(buttons), rowTitles: inventory(rowTitles) },
    metrics: {
      words: words(text(document.body)),
      controls: seen.filter((el) => el.matches(INTERACTIVE)).length,
      height: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
      dialogs: dialogs.length,
    },
    scroller: (() => {
      const s = seen.find((el) => el.scrollHeight > el.clientHeight + 80 && /auto|scroll/.test(style(el).overflowY) && el.clientHeight * el.clientWidth > view * 0.4 && el !== document.scrollingElement);
      return s ? { selector: path(s), hidden: s.scrollHeight - s.clientHeight } : null;
    })(),
  };
};
