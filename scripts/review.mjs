// Builds a focused one-change-at-a-time before/after review website (Accept, Decline, Note).
// Primary input: review.json with one before/after screenshot pair per single change.
// Also supports two scan directories directly (beforeDir, afterDir) as a single-change deck.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function imgDataUri(filePath) {
  if (!existsSync(filePath)) return null;
  const ext = filePath.toLowerCase().endsWith('.jpg') || filePath.toLowerCase().endsWith('.jpeg') ? 'jpeg' : 'png';
  return `data:image/${ext};base64,${readFileSync(filePath).toString('base64')}`;
}

function loadShots(ref, baseDir) {
  if (!ref) return [];
  const abs = existsSync(resolve(baseDir, ref)) ? resolve(baseDir, ref) : resolve(ref);
  if (!existsSync(abs)) return [];
  if (statSync(abs).isFile()) {
    const uri = imgDataUri(abs);
    return uri ? [{ viewport: 'default', label: 'Page', srcs: [uri] }] : [];
  }
  const repPath = join(abs, 'report.json');
  if (!existsSync(repPath)) return [];
  const rep = readJson(repPath);
  return (rep.views || []).map((v) => {
    const w = Number(String(v.viewport).split('x')[0]) || 0;
    return {
      viewport: v.viewport,
      label: w && w < 700 ? `Mobile (${v.viewport})` : `Desktop (${v.viewport})`,
      srcs: (v.files?.clean || []).map((f) => imgDataUri(join(abs, f))).filter(Boolean),
    };
  }).filter((v) => v.srcs.length);
}

function pairViews(beforeShots, afterShots) {
  const list = afterShots.length ? afterShots : beforeShots;
  return list.map((a, idx) => {
    const b = beforeShots.find((x) => x.viewport === a.viewport) || beforeShots[idx] || { srcs: [] };
    return {
      viewport: a.viewport,
      label: a.label,
      before: b.srcs,
      after: afterShots.length ? a.srcs : [],
    };
  });
}

function loadManifest(targetOrBefore, maybeAfter, opt, rules) {
  // Mode 1: single manifest file (unslop.mjs review .unslop/review.json)
  if (!maybeAfter) {
    const manifestPath = resolve(targetOrBefore);
    const baseDir = dirname(manifestPath);
    const raw = readJson(manifestPath);
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.changes) ? raw.changes : [];
    const target = (!Array.isArray(raw) && raw.target) || '';
    const changes = list.map((c, idx) => {
      const rule = c.rule ? Number(c.rule) : null;
      const beforeShots = loadShots(c.before, baseDir);
      const afterShots = loadShots(c.after, baseDir);
      return {
        id: String(c.id || `c${idx + 1}`),
        rule,
        title: String(c.title || (rule ? rules[rule] : `Change ${idx + 1}`)),
        file: String(c.file || (Array.isArray(c.files) ? c.files[0] : '') || ''),
        commit: c.commit ? String(c.commit) : '',
        views: pairViews(beforeShots, afterShots),
      };
    });
    const outDir = baseDir;
    return { target, changes, outDir };
  }

  // Mode 2: two scan dirs (unslop.mjs review <before-dir> <after-dir>)
  const bDir = resolve(targetOrBefore), aDir = resolve(maybeAfter);
  const bRep = existsSync(join(bDir, 'report.json')) ? readJson(join(bDir, 'report.json')) : {};
  const aRep = existsSync(join(aDir, 'report.json')) ? readJson(join(aDir, 'report.json')) : {};
  const views = pairViews(loadShots(bDir, process.cwd()), loadShots(aDir, process.cwd()));
  let title = opt.title || 'Visual change';
  let rule = opt.rule ? Number(opt.rule) : null;
  if (!opt.title && bRep.views?.[0] && aRep.views?.[0]) {
    const bRules = new Set((bRep.views[0].findings || []).map((f) => f.rule));
    const aRules = new Set((aRep.views[0].findings || []).map((f) => f.rule));
    const fixed = [...bRules].filter((r) => !aRules.has(r));
    if (fixed.length === 1) { rule = fixed[0]; title = rules[rule] || `Rule #${rule}`; }
  }
  return {
    target: aRep.target || bRep.target || '',
    changes: [{ id: 'c1', rule, title, file: '', commit: '', views }],
    outDir: aDir,
  };
}

function renderHtml(payload, liveServer) {
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Review UI changes</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; }
  :root {
    --bg: #f6f6f4;
    --surface: #ffffff;
    --subtle: #eeeeea;
    --border: #e2e2dd;
    --border-strong: #c6c6bf;
    --ink: #15171a;
    --muted: #5c6066;
    --accept-bg: #e7f4ec;
    --accept-ink: #165b33;
    --accept-border: #b6dfc5;
    --decline-bg: #fbeaea;
    --decline-ink: #8f1d1d;
    --decline-border: #efc0c0;
    --focus: #1b62d6;
    --card-r: 16px;
    --inner-r: 6px;
  }
  html { scrollbar-gutter: stable; background: var(--bg); color: var(--ink); font: 14px/1.45 system-ui, -apple-system, sans-serif; }
  body { min-height: 100vh; }
  button, textarea { font: inherit; color: inherit; }
  button { cursor: pointer; }
  :focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }

  .shell { max-width: 1320px; margin: 0 auto; padding: 18px 20px 40px; }

  .topbar {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 12px; padding-bottom: 14px; border-bottom: 1px solid var(--border);
  }
  .head-left { display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px; min-width: 0; }
  .step-counter { font-size: 13px; font-weight: 700; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .change-title { font-size: 18px; font-weight: 700; line-height: 1.25; }
  .change-meta { font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .change-meta code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }

  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    min-height: 36px; padding: 0 14px; border-radius: var(--inner-r);
    border: 1px solid var(--border-strong); background: var(--surface);
    font-size: 14px; font-weight: 600; white-space: nowrap;
    transition: background-color 120ms ease, border-color 120ms ease;
  }
  .btn:hover { background: var(--subtle); }
  .btn:disabled { opacity: 0.45; cursor: default; }
  .btn.primary { background: var(--ink); color: #fff; border-color: var(--ink); }
  .btn.primary:hover { background: #2c2f34; border-color: #2c2f34; }
  .btn.accept[aria-pressed="true"] { background: var(--accept-bg); color: var(--accept-ink); border-color: var(--accept-border); }
  .btn.decline[aria-pressed="true"] { background: var(--decline-bg); color: var(--decline-ink); border-color: var(--decline-border); }
  .btn.note[aria-pressed="true"] { background: var(--subtle); border-color: var(--ink); }
  .kbd { font-size: 11px; color: var(--muted); font-weight: 500; }
  .btn.primary .kbd { color: rgba(255,255,255,0.7); }

  .strip {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 12px; margin-top: 12px;
  }
  .pills { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .pill {
    position: relative; min-width: 28px; height: 28px; padding: 0 8px;
    border-radius: 6px; border: 1px solid var(--border); background: var(--surface);
    font-size: 12px; font-weight: 600; color: var(--muted); font-variant-numeric: tabular-nums;
  }
  .pill:hover { background: var(--subtle); color: var(--ink); }
  .pill.accepted { background: var(--accept-bg); color: var(--accept-ink); border-color: var(--accept-border); }
  .pill.declined { background: var(--decline-bg); color: var(--decline-ink); border-color: var(--decline-border); }
  .pill.current { border-color: var(--ink); color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink); }
  .pill.has-note::after {
    content: ""; position: absolute; top: 3px; right: 3px; width: 5px; height: 5px;
    border-radius: 50%; background: var(--ink);
  }

  .view-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .seg { display: inline-flex; background: var(--subtle); padding: 3px; border-radius: 9px; gap: 2px; }
  .seg button {
    border: 0; background: transparent; min-height: 28px; padding: 0 10px;
    border-radius: 6px; font-size: 13px; font-weight: 600; color: var(--muted);
  }
  .seg button[aria-pressed="true"] { background: var(--surface); color: var(--ink); box-shadow: 0 1px 2px rgba(0,0,0,0.08); }

  .note-bar { margin-top: 12px; display: none; }
  .note-bar.open { display: block; }
  .note-bar textarea {
    width: 100%; min-height: 60px; padding: 8px 12px; resize: vertical;
    border: 1px solid var(--border-strong); border-radius: var(--inner-r);
    background: var(--surface); font-size: 14px;
  }

  .banner {
    margin-top: 12px; padding: 10px 14px; border-radius: var(--inner-r);
    font-size: 14px; display: none;
  }
  .banner.ok { display: block; background: var(--accept-bg); color: var(--accept-ink); border: 1px solid var(--accept-border); }
  .banner.err { display: block; background: var(--decline-bg); color: var(--decline-ink); border: 1px solid var(--decline-border); }

  .viewer {
    margin-top: 14px; background: var(--surface); border: 1px solid var(--border);
    border-radius: var(--card-r); padding: 10px;
  }
  .sbs { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; align-items: start; }
  @media (max-width: 780px) { .sbs { grid-template-columns: 1fr; } }
  .col-head { font-size: 13px; font-weight: 600; color: var(--muted); margin-bottom: 6px; }
  .frame { border: 1px solid var(--border); border-radius: var(--inner-r); overflow: hidden; background: var(--bg); }
  .stack { display: flex; flex-direction: column; }
  .stack img, .frame canvas { display: block; width: 100%; height: auto; }

  .slider-wrap { position: relative; border: 1px solid var(--border); border-radius: var(--inner-r); overflow: hidden; background: var(--bg); user-select: none; }
  .slider-after { position: absolute; inset: 0; clip-path: inset(0 calc(100% - var(--pos, 50%)) 0 0); }
  .slider-line { position: absolute; top: 0; bottom: 0; left: var(--pos, 50%); width: 2px; background: var(--ink); transform: translateX(-1px); pointer-events: none; }
  .slider-knob {
    position: absolute; top: 50%; left: var(--pos, 50%); transform: translate(-50%, -50%);
    width: 34px; height: 34px; border-radius: 50%; background: var(--ink); color: #fff;
    display: grid; place-items: center; font-size: 13px; font-weight: 700; pointer-events: none;
  }
  .slider-tag {
    position: absolute; top: 10px; padding: 3px 8px; border-radius: 6px;
    background: rgba(21, 23, 26, 0.8); color: #fff; font-size: 13px; font-weight: 600; pointer-events: none;
  }
  .slider-tag.left { left: 10px; }
  .slider-tag.right { right: 10px; }
  .slider-range { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: ew-resize; }
  .empty { padding: 32px; text-align: center; color: var(--muted); font-size: 13px; }

  .summary-card {
    margin-top: 14px; background: var(--surface); border: 1px solid var(--border);
    border-radius: var(--card-r); padding: 20px; max-width: 760px;
  }
  .summary-counts { font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; margin-bottom: 14px; }
  .summary-list { list-style: none; padding: 0; border-top: 1px solid var(--border); }
  .summary-row {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    width: 100%; padding: 10px 8px; margin: 0 -8px; border: 0; border-bottom: 1px solid var(--border);
    background: transparent; text-align: left; border-radius: var(--inner-r);
    transition: background-color 120ms ease;
  }
  .summary-row:hover { background: var(--bg); }
  .summary-row .row-title { font-weight: 600; font-size: 14px; }
  .summary-row .row-note { font-size: 13px; color: var(--muted); margin-top: 2px; }
  .badge { font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 6px; white-space: nowrap; }
  .badge.accepted { background: var(--accept-bg); color: var(--accept-ink); }
  .badge.declined { background: var(--decline-bg); color: var(--decline-ink); }
  .badge.pending { background: var(--subtle); color: var(--muted); }
  .summary-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 18px; }
  .overall { margin-top: 16px; }
  .overall label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
  .overall textarea {
    width: 100%; min-height: 68px; padding: 8px 10px; resize: vertical;
    border: 1px solid var(--border-strong); border-radius: var(--inner-r); background: var(--surface);
  }
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="head-left">
      <span class="step-counter" id="counter"></span>
      <h1 class="change-title" id="title"></h1>
      <span class="change-meta" id="meta"></span>
    </div>
    <div class="actions" id="top-actions"></div>
  </header>

  <div class="strip">
    <div class="pills" id="pills" role="navigation" aria-label="Changes"></div>
    <div class="view-controls" id="view-controls"></div>
  </div>

  <div class="note-bar" id="note-bar">
    <textarea id="note-input" aria-label="Note for this change" placeholder="Note for this change"></textarea>
  </div>

  <div class="banner" id="banner" role="alert"></div>
  <main id="stage"></main>
</div>

<script>
const DATA = ${safeJson};
const LIVE = ${liveServer ? 'true' : 'false'};
const STORAGE_KEY = 'unslop-deck:' + DATA.target + ':' + DATA.changes.map((c) => c.id).join(',');

const state = {
  idx: 0, // DATA.changes.length means summary screen
  viewIdx: 0,
  mode: 'focus', // focus | full | slider
  sliderPos: 50,
  noteOpen: false,
  decisions: Object.fromEntries(DATA.changes.map((c) => [c.id, { status: 'pending', note: '' }])),
  generalNote: '',
};

try {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  if (saved) {
    for (const c of DATA.changes) {
      if (saved.decisions?.[c.id]) state.decisions[c.id] = { status: saved.decisions[c.id].status || 'pending', note: saved.decisions[c.id].note || '' };
    }
    state.generalNote = saved.generalNote || '';
  }
} catch {}

const persist = () => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ decisions: state.decisions, generalNote: state.generalNote })); } catch {}
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cropCache = new Map();

function setBanner(kind, text) {
  const el = document.getElementById('banner');
  el.className = kind ? 'banner ' + kind : 'banner';
  el.textContent = text || '';
}

function buildResult() {
  const items = DATA.changes.map((c) => ({
    id: c.id,
    rule: c.rule,
    title: c.title,
    file: c.file,
    commit: c.commit || undefined,
    status: state.decisions[c.id].status,
    note: state.decisions[c.id].note.trim(),
  }));
  return {
    target: DATA.target,
    reviewedAt: new Date().toISOString(),
    summary: {
      accepted: items.filter((i) => i.status === 'accepted').length,
      declined: items.filter((i) => i.status === 'declined').length,
      pending: items.filter((i) => i.status === 'pending').length,
      withNotes: items.filter((i) => i.note).length,
    },
    items,
    generalNote: state.generalNote.trim(),
  };
}

function formatMarkdown(res) {
  const lines = ['# UI Review Decisions', '', 'Target: ' + (res.target || 'current page')];
  const groups = [
    ['Declined (revert these)', res.items.filter((i) => i.status === 'declined')],
    ['Accepted with notes (keep and adjust)', res.items.filter((i) => i.status === 'accepted' && i.note)],
    ['Undecided with notes', res.items.filter((i) => i.status === 'pending' && i.note)],
    ['Accepted', res.items.filter((i) => i.status === 'accepted' && !i.note)],
    ['Undecided', res.items.filter((i) => i.status === 'pending' && !i.note)],
  ];
  for (const [heading, list] of groups) {
    if (!list.length) continue;
    lines.push('', '## ' + heading);
    for (const i of list) {
      const prefix = i.rule ? '#' + i.rule + ' ' : '';
      const file = i.file ? ' (' + i.file + ')' : '';
      lines.push('- ' + prefix + i.title + file + (i.note ? ': ' + i.note : ''));
    }
  }
  if (res.generalNote) lines.push('', '## Overall notes', res.generalNote);
  return lines.join('\\n') + '\\n';
}

function loadImg(src) {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = fail;
    img.src = src;
  });
}

async function stitchCanvas(srcs) {
  const imgs = await Promise.all(srcs.map(loadImg));
  const w = Math.max(...imgs.map((i) => i.naturalWidth));
  const h = imgs.reduce((s, i) => s + i.naturalHeight, 0);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  let y = 0;
  for (const i of imgs) { ctx.drawImage(i, 0, y); y += i.naturalHeight; }
  return c;
}

async function computeFocusedPair(cacheKey, beforeSrcs, afterSrcs) {
  if (cropCache.has(cacheKey)) return cropCache.get(cacheKey);
  if (!beforeSrcs.length || !afterSrcs.length) return null;
  const [bc, ac] = await Promise.all([stitchCanvas(beforeSrcs), stitchCanvas(afterSrcs)]);
  const w = Math.min(bc.width, ac.width);
  const minH = Math.min(bc.height, ac.height);
  const maxH = Math.max(bc.height, ac.height);
  const bd = bc.getContext('2d').getImageData(0, 0, w, minH).data;
  const ad = ac.getContext('2d').getImageData(0, 0, w, minH).data;

  let top = maxH, bottom = 0;
  for (let y = 0; y < minH; y += 4) {
    const row = y * w * 4;
    for (let x = 0; x < w; x += 4) {
      const i = row + x * 4;
      const diff = Math.abs(bd[i] - ad[i]) + Math.abs(bd[i + 1] - ad[i + 1]) + Math.abs(bd[i + 2] - ad[i + 2]);
      if (diff > 28) {
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        break;
      }
    }
  }
  if (bc.height !== ac.height) {
    if (minH < top) top = minH;
    bottom = maxH;
  }
  if (top >= bottom || (bottom - top) > maxH * 0.78) {
    cropCache.set(cacheKey, null);
    return null;
  }
  const pad = 120;
  let y0 = Math.max(0, top - pad);
  let y1 = Math.min(maxH, bottom + pad);
  if (y1 - y0 < 360) {
    const need = 360 - (y1 - y0);
    y0 = Math.max(0, y0 - Math.floor(need / 2));
    y1 = Math.min(maxH, y0 + 360);
  }
  const crop = (srcCanvas) => {
    const h = Math.max(1, Math.min(y1, srcCanvas.height) - y0);
    const out = document.createElement('canvas');
    out.width = srcCanvas.width;
    out.height = h;
    out.getContext('2d').drawImage(srcCanvas, 0, y0, srcCanvas.width, h, 0, 0, srcCanvas.width, h);
    return out.toDataURL('image/png');
  };
  const pair = { before: [crop(bc)], after: [crop(ac)] };
  cropCache.set(cacheKey, pair);
  return pair;
}

function imgStack(srcs, alt) {
  if (!srcs.length) return '<div class="empty">No screenshot</div>';
  return '<div class="stack">' + srcs.map((s, i) => '<img src="' + s + '" alt="' + esc(alt) + ' ' + (i + 1) + '">').join('') + '</div>';
}

function decide(status) {
  const c = DATA.changes[state.idx];
  if (!c) return;
  const d = state.decisions[c.id];
  d.status = d.status === status ? 'pending' : status;
  persist();
  if (d.status !== 'pending') {
    state.noteOpen = false;
    state.idx = Math.min(DATA.changes.length, state.idx + 1);
  }
  render();
}

function goTo(i) {
  state.idx = Math.max(0, Math.min(DATA.changes.length, i));
  const c = DATA.changes[state.idx];
  state.noteOpen = Boolean(c && state.decisions[c.id].note.trim());
  render();
}

async function copyFeedback(btn) {
  const md = formatMarkdown(buildResult());
  try {
    await navigator.clipboard.writeText(md);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = md;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  const prev = btn.textContent;
  btn.textContent = 'Copied';
  setTimeout(() => { btn.textContent = prev; }, 1400);
}

function downloadJson() {
  const blob = new Blob([JSON.stringify(buildResult(), null, 2) + '\\n'], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'review-decisions.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

async function submitReview(btn) {
  const res = buildResult();
  try {
    const r = await fetch('/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(res) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    setBanner('ok', 'Saved review-decisions.json. You can close this tab and return to your agent.');
    btn.disabled = true;
  } catch {
    setBanner('err', 'Could not reach the local review server. Use Copy feedback and paste it into your agent.');
  }
}

function renderPills() {
  const wrap = document.getElementById('pills');
  const stepPills = DATA.changes.map((c, i) => {
    const d = state.decisions[c.id];
    const cls = ['pill', d.status !== 'pending' ? d.status : '', i === state.idx ? 'current' : '', d.note.trim() ? 'has-note' : ''].filter(Boolean).join(' ');
    return '<button type="button" class="' + cls + '" data-i="' + i + '" title="' + esc(c.title) + '">' + (i + 1) + '</button>';
  }).join('');
  const sumCls = ['pill', state.idx === DATA.changes.length ? 'current' : ''].filter(Boolean).join(' ');
  wrap.innerHTML = stepPills + '<button type="button" class="' + sumCls + '" data-i="' + DATA.changes.length + '">Summary</button>';
  wrap.querySelectorAll('button').forEach((b) => { b.onclick = () => goTo(Number(b.dataset.i)); });
}

function renderSummary() {
  const res = buildResult();
  document.getElementById('counter').textContent = 'Summary';
  document.getElementById('title').textContent = 'Finish review';
  document.getElementById('meta').textContent = DATA.target || '';
  document.getElementById('view-controls').innerHTML = '';
  document.getElementById('note-bar').className = 'note-bar';

  const top = document.getElementById('top-actions');
  top.innerHTML =
    '<button type="button" class="btn" id="accept-rest">Accept remaining</button>' +
    '<button type="button" class="btn" id="dl-btn">Download JSON</button>' +
    '<button type="button" class="btn' + (LIVE ? '' : ' primary') + '" id="copy-btn">Copy feedback</button>' +
    (LIVE ? '<button type="button" class="btn primary" id="finish-btn">Finish review</button>' : '');

  top.querySelector('#accept-rest').onclick = () => {
    for (const d of Object.values(state.decisions)) if (d.status === 'pending') d.status = 'accepted';
    persist();
    render();
  };
  top.querySelector('#dl-btn').onclick = downloadJson;
  top.querySelector('#copy-btn').onclick = (e) => copyFeedback(e.currentTarget);
  const fBtn = top.querySelector('#finish-btn');
  if (fBtn) fBtn.onclick = () => submitReview(fBtn);

  const s = res.summary;
  const rows = res.items.map((item, i) => {
    const label = item.status === 'accepted' ? 'Accepted' : item.status === 'declined' ? 'Declined' : 'Undecided';
    return (
      '<li><button type="button" class="summary-row" data-i="' + i + '">' +
        '<div><div class="row-title">' + (i + 1) + '. ' + esc(item.title) + '</div>' +
        (item.note ? '<div class="row-note">' + esc(item.note) + '</div>' : '') + '</div>' +
        '<span class="badge ' + item.status + '">' + label + '</span>' +
      '</button></li>'
    );
  }).join('');

  const stage = document.getElementById('stage');
  stage.innerHTML =
    '<div class="summary-card">' +
      '<p class="summary-counts">' + s.accepted + ' accepted, ' + s.declined + ' declined' + (s.pending ? ', ' + s.pending + ' undecided' : '') + (s.withNotes ? ', ' + s.withNotes + ' notes' : '') + '</p>' +
      '<ul class="summary-list">' + rows + '</ul>' +
      '<div class="overall"><label for="overall-note">Overall notes</label>' +
      '<textarea id="overall-note" placeholder="Optional note for the agent">' + esc(state.generalNote) + '</textarea></div>' +
    '</div>';

  stage.querySelectorAll('.summary-row').forEach((b) => { b.onclick = () => goTo(Number(b.dataset.i)); });
  stage.querySelector('#overall-note').oninput = (e) => { state.generalNote = e.target.value; persist(); };
}

async function renderStage() {
  const c = DATA.changes[state.idx];
  const stage = document.getElementById('stage');
  const v = c.views[state.viewIdx] || c.views[0];
  if (!v) { stage.innerHTML = '<div class="viewer"><div class="empty">No screenshots for this change.</div></div>'; return; }

  let beforeSrcs = v.before, afterSrcs = v.after;
  if (state.mode === 'focus') {
    const key = c.id + ':' + v.viewport;
    const focused = await computeFocusedPair(key, v.before, v.after);
    if (focused) { beforeSrcs = focused.before; afterSrcs = focused.after; }
  }
  // Guard against rapid navigation while async crop resolved.
  if (DATA.changes[state.idx]?.id !== c.id) return;

  if (state.mode === 'slider') {
    stage.innerHTML =
      '<div class="viewer"><div class="slider-wrap" id="slider-wrap" style="--pos:' + state.sliderPos + '%">' +
        '<div>' + imgStack(beforeSrcs, 'Before') + '</div>' +
        '<div class="slider-after">' + imgStack(afterSrcs, 'After') + '</div>' +
        '<span class="slider-tag left">After</span><span class="slider-tag right">Before</span>' +
        '<div class="slider-line"></div><div class="slider-knob" aria-hidden="true">||</div>' +
        '<input class="slider-range" type="range" min="0" max="100" value="' + state.sliderPos + '" aria-label="Reveal after screenshot">' +
      '</div></div>';
    const range = stage.querySelector('.slider-range');
    const wrap = stage.querySelector('#slider-wrap');
    range.oninput = () => { state.sliderPos = Number(range.value); wrap.style.setProperty('--pos', state.sliderPos + '%'); };
    return;
  }

  stage.innerHTML =
    '<div class="viewer"><div class="sbs">' +
      '<div><div class="col-head">Before</div><div class="frame">' + imgStack(beforeSrcs, 'Before') + '</div></div>' +
      '<div><div class="col-head">After</div><div class="frame">' + imgStack(afterSrcs, 'After') + '</div></div>' +
    '</div></div>';
}

function render() {
  renderPills();
  if (state.idx >= DATA.changes.length) { renderSummary(); return; }

  const c = DATA.changes[state.idx];
  const d = state.decisions[c.id];
  if (state.viewIdx >= c.views.length) state.viewIdx = 0;

  document.getElementById('counter').textContent = (state.idx + 1) + ' / ' + DATA.changes.length;
  document.getElementById('title').textContent = c.title;
  const metaParts = [];
  if (c.rule) metaParts.push('#' + c.rule);
  if (c.file) metaParts.push('<code>' + esc(c.file) + '</code>');
  document.getElementById('meta').innerHTML = metaParts.join(' · ');

  const top = document.getElementById('top-actions');
  top.innerHTML =
    '<button type="button" class="btn accept" id="accept-btn" aria-pressed="' + (d.status === 'accepted') + '">Accept <span class="kbd">A</span></button>' +
    '<button type="button" class="btn decline" id="decline-btn" aria-pressed="' + (d.status === 'declined') + '">Decline <span class="kbd">D</span></button>' +
    '<button type="button" class="btn note" id="note-btn" aria-pressed="' + (state.noteOpen || Boolean(d.note.trim())) + '">' + (d.note.trim() ? 'Note (1)' : 'Note') + ' <span class="kbd">N</span></button>' +
    '<button type="button" class="btn primary" id="done-btn">Finish</button>';

  top.querySelector('#accept-btn').onclick = () => decide('accepted');
  top.querySelector('#decline-btn').onclick = () => decide('declined');
  top.querySelector('#note-btn').onclick = () => {
    state.noteOpen = !state.noteOpen;
    render();
    if (state.noteOpen) document.getElementById('note-input').focus();
  };
  top.querySelector('#done-btn').onclick = () => goTo(DATA.changes.length);

  const noteBar = document.getElementById('note-bar');
  const noteInput = document.getElementById('note-input');
  noteBar.className = 'note-bar' + (state.noteOpen || d.note.trim() ? ' open' : '');
  if (noteInput.value !== d.note) noteInput.value = d.note;
  noteInput.oninput = () => {
    d.note = noteInput.value;
    state.noteOpen = true;
    persist();
    renderPills();
    const nb = document.getElementById('note-btn');
    if (nb) nb.innerHTML = (d.note.trim() ? 'Note (1)' : 'Note') + ' <span class="kbd">N</span>';
  };

  const vc = document.getElementById('view-controls');
  const vpButtons = c.views.length > 1
    ? '<div class="seg" role="group" aria-label="Viewport">' + c.views.map((v, i) => '<button type="button" data-v="' + i + '" aria-pressed="' + (i === state.viewIdx) + '">' + esc(v.label) + '</button>').join('') + '</div>'
    : '';
  vc.innerHTML =
    vpButtons +
    '<div class="seg" role="group" aria-label="View">' +
      '<button type="button" data-m="focus" aria-pressed="' + (state.mode === 'focus') + '">Focused</button>' +
      '<button type="button" data-m="full" aria-pressed="' + (state.mode === 'full') + '">Full page</button>' +
      '<button type="button" data-m="slider" aria-pressed="' + (state.mode === 'slider') + '">Slider</button>' +
    '</div>';
  vc.querySelectorAll('[data-v]').forEach((b) => { b.onclick = () => { state.viewIdx = Number(b.dataset.v); render(); }; });
  vc.querySelectorAll('[data-m]').forEach((b) => { b.onclick = () => { state.mode = b.dataset.m; render(); }; });

  renderStage();
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (['TEXTAREA', 'INPUT'].includes(document.activeElement?.tagName)) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(state.idx - 1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); goTo(state.idx + 1); }
  else if (state.idx < DATA.changes.length) {
    if (e.key.toLowerCase() === 'a') { e.preventDefault(); decide('accepted'); }
    else if (e.key.toLowerCase() === 'd') { e.preventDefault(); decide('declined'); }
    else if (e.key.toLowerCase() === 'n') {
      e.preventDefault();
      state.noteOpen = true;
      render();
      document.getElementById('note-input').focus();
    }
  }
});

render();
</script>
</body>
</html>
`;
}

export function formatDecisionsMarkdown(res) {
  const lines = ['# UI Review Decisions', '', `Target: ${res.target || 'current page'}`];
  const groups = [
    ['Declined (revert these)', res.items.filter((i) => i.status === 'declined')],
    ['Accepted with notes (keep and adjust)', res.items.filter((i) => i.status === 'accepted' && i.note)],
    ['Undecided with notes', res.items.filter((i) => i.status === 'pending' && i.note)],
    ['Accepted', res.items.filter((i) => i.status === 'accepted' && !i.note)],
    ['Undecided', res.items.filter((i) => i.status === 'pending' && !i.note)],
  ];
  for (const [heading, list] of groups) {
    if (!list.length) continue;
    lines.push('', `## ${heading}`);
    for (const i of list) {
      const prefix = i.rule ? `#${i.rule} ` : '';
      const file = i.file ? ` (${i.file})` : '';
      lines.push(`- ${prefix}${i.title}${file}${i.note ? `: ${i.note}` : ''}`);
    }
  }
  if (res.generalNote) lines.push('', '## Overall notes', res.generalNote);
  return lines.join('\n') + '\n';
}

function openUrl(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {}
}

export async function review(firstArg, secondArg, opt = {}, rules = {}) {
  const { target, changes, outDir } = loadManifest(firstArg, secondArg, opt, rules);
  const payload = { target, generatedAt: new Date().toISOString(), changes };
  const htmlFile = resolve(opt.out || join(outDir, 'review.html'));
  const decisionsFile = join(outDir, 'review-decisions.json');
  mkdirSync(dirname(htmlFile), { recursive: true });

  writeFileSync(htmlFile, renderHtml(payload, false));
  if (opt.static) return { htmlFile, decisionsFile, staticOnly: true };

  const liveHtml = renderHtml(payload, true);
  return await new Promise((ok, fail) => {
    const server = createServer((req, res) => {
      if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(liveHtml);
        return;
      }
      if (req.method === 'POST' && req.url === '/submit') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; if (body.length > 2_000_000) req.destroy(); });
        req.on('end', () => {
          try {
            const decisions = JSON.parse(body);
            writeFileSync(decisionsFile, JSON.stringify(decisions, null, 2) + '\n');
            res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
            setTimeout(() => {
              server.closeAllConnections();
              server.close(() => ok({ htmlFile, decisionsFile, decisions, md: formatDecisionsMarkdown(decisions) }));
            }, 250);
          } catch (e) {
            res.writeHead(400, { 'content-type': 'text/plain' }).end(e.message);
          }
        });
        return;
      }
      res.writeHead(404).end('Not found');
    });
    server.on('error', fail);
    const port = opt.port ? Number(opt.port) : 0;
    server.listen(port, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      console.log(`Review page ready: ${url} (${changes.length} change${changes.length === 1 ? '' : 's'})`);
      console.log(`Standalone HTML:   ${htmlFile}`);
      console.log('Review each change (Accept / Decline / Note), then press Finish review...');
      if (!opt['no-open']) openUrl(url);
    });
  });
}
