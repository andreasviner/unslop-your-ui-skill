// Live-updating one-change-at-a-time HTML review server & Web UI (with PC/Phone toggle,
// live patch replay on Accept/Decline, HTML/CSS/Source diff inspector, and legacy screenshot fallback).
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { createMaterializer, loadSessionFull, readStateFrameHtml } from './session.mjs';
import { computeSnapshotDiff, formatDiffForModel } from './snapshot.mjs';

const ASSET_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.avif': 'image/avif', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.css': 'text/css; charset=utf-8',
};

function readJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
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

export function formatDecisionsMarkdown(res) {
  const lines = ['# UI Review Decisions', '', `Target: ${res.target || 'current page'}`];
  if (res.appliedOnDisk) {
    lines.push(`Workspace updated: accepted changes kept, declined changes reverted (${res.touchedFiles?.length || 0} file${res.touchedFiles?.length === 1 ? '' : 's'} synced).`);
  }
  const groups = [
    ['Declined (reverted)', res.items.filter((i) => i.status === 'declined')],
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

// Tiny script injected ONLY when serving a preview frame inside the review UI.
// Keeps :hover working while syncing scroll, auto-focusing, highlighting changed nodes, and blocking link nav.
const FRAME_BRIDGE = `<script data-unslop-bridge>
(() => {
  const params = new URLSearchParams(location.search);
  const side = params.get('side') || '';
  const style = document.createElement('style');
  style.textContent = '[data-unslop-hi="1"]{outline:2px dashed #1b62d6!important;outline-offset:4px!important}';
  document.head.appendChild(style);

  // Prevent link navigation or form submissions from leaving the snapshot while keeping hover states intact.
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[href], button[type="submit"]');
    if (a) e.preventDefault();
  }, true);
  document.addEventListener('submit', (e) => e.preventDefault(), true);

  let lock = false;
  let lockTimer = 0;
  window.addEventListener('scroll', () => {
    if (lock) return;
    parent.postMessage({ type: 'unslop:scroll', side, scrollY: window.scrollY }, '*');
  }, { passive: true });

  const setHighlights = (selectors, show) => {
    for (const el of document.querySelectorAll('[data-unslop-hi]')) el.removeAttribute('data-unslop-hi');
    if (!show || !Array.isArray(selectors)) return;
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        if (el && el !== document.body) el.setAttribute('data-unslop-hi', '1');
      } catch {}
    }
  };

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'unslop:scrollTo') {
      lock = true;
      clearTimeout(lockTimer);
      window.scrollTo({ top: msg.scrollY || 0, behavior: 'instant' });
      lockTimer = setTimeout(() => { lock = false; }, 60);
    } else if (msg.type === 'unslop:highlights') {
      setHighlights(msg.selectors, msg.show);
    }
  });

  const report = () => {
    parent.postMessage({
      type: 'unslop:ready',
      side,
      scrollHeight: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0),
    }, '*');
  };
  if (document.readyState === 'complete') report();
  else window.addEventListener('load', report);
  report();
})();
</script>`;

function injectFrameBridge(html) {
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${FRAME_BRIDGE}\n</body>`);
  return html + '\n' + FRAME_BRIDGE;
}

function renderLiveUiHtml(bootstrap) {
  const safeBootstrap = JSON.stringify(bootstrap).replace(/</g, '\\u003c');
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
    --warn-bg: #fef4e3;
    --warn-ink: #7a4b00;
    --warn-border: #edd3a1;
    --focus: #1b62d6;
    --card-r: 14px;
    --inner-r: 6px;
  }
  html {
    scrollbar-gutter: stable;
    scrollbar-width: thin;
    background: var(--bg);
    color: var(--ink);
    font: 14px/1.45 system-ui, -apple-system, sans-serif;
  }
  body { min-height: 100vh; }
  button, textarea, input { font: inherit; color: inherit; }
  button { cursor: pointer; }
  :focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }

  .shell { max-width: 1400px; margin: 0 auto; padding: 16px 20px 36px; }

  .topbar {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--border);
  }
  .head-left { display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px; min-width: 0; }
  .step-counter { font-size: 13px; font-weight: 700; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .change-title { font-size: 18px; font-weight: 700; line-height: 1.25; }
  .change-meta { font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .change-meta code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }

  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    min-height: 36px; padding: 0 13px; border-radius: var(--inner-r);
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
  .btn.primary .kbd { color: rgba(255,255,255,0.72); }

  .strip {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 10px; margin-top: 12px;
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
    display: inline-flex; align-items: center; gap: 5px;
    border: 0; background: transparent; min-height: 28px; padding: 0 10px;
    border-radius: 6px; font-size: 13px; font-weight: 600; color: var(--muted); white-space: nowrap;
  }
  .seg button[aria-pressed="true"] { background: var(--surface); color: var(--ink); box-shadow: 0 1px 2px rgba(0,0,0,0.08); }
  .seg button svg { width: 14px; height: 14px; flex-shrink: 0; }

  .toggle-btn {
    min-height: 32px; padding: 0 10px; border-radius: 6px;
    border: 1px solid var(--border); background: var(--surface);
    font-size: 13px; font-weight: 600; color: var(--muted);
  }
  .toggle-btn:hover { background: var(--subtle); color: var(--ink); }
  .toggle-btn[aria-pressed="true"] { border-color: var(--ink); color: var(--ink); background: var(--surface); }

  .note-bar { margin-top: 10px; display: none; }
  .note-bar.open { display: block; }
  .note-bar textarea {
    width: 100%; min-height: 58px; padding: 8px 12px; resize: vertical;
    border: 1px solid var(--border-strong); border-radius: var(--inner-r);
    background: var(--surface); font-size: 14px;
  }

  .banner {
    margin-top: 10px; padding: 9px 13px; border-radius: var(--inner-r);
    font-size: 13px; display: none;
  }
  .banner.ok { display: block; background: var(--accept-bg); color: var(--accept-ink); border: 1px solid var(--accept-border); }
  .banner.err { display: block; background: var(--decline-bg); color: var(--decline-ink); border: 1px solid var(--decline-border); }
  .banner.warn { display: block; background: var(--warn-bg); color: var(--warn-ink); border: 1px solid var(--warn-border); }

  .viewer {
    margin-top: 12px; background: var(--surface); border: 1px solid var(--border);
    border-radius: var(--card-r); padding: 10px;
  }
  .viewer-bar {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 8px; padding: 0 2px 8px; font-size: 13px; color: var(--muted);
    font-variant-numeric: tabular-nums; min-height: 28px;
  }
  .viewer-status { display: inline-flex; align-items: center; gap: 8px; }
  .rebase-tag {
    font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 6px;
    background: var(--subtle); color: var(--ink);
  }
  .delta-metrics { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; font-size: 12px; }
  .delta-metrics strong { color: var(--ink); font-weight: 600; }

  .sbs { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; align-items: start; }
  @media (max-width: 820px) { .sbs { grid-template-columns: 1fr; } }
  .col-head {
    display: flex; align-items: baseline; justify-content: space-between; gap: 8px;
    font-size: 13px; font-weight: 600; color: var(--muted); margin-bottom: 6px; padding: 0 2px;
  }
  .col-sub { font-size: 12px; font-weight: 500; color: var(--muted); }

  .vp-stage {
    position: relative;
    height: min(72vh, 720px);
    min-height: 460px;
    border: 1px solid var(--border);
    border-radius: var(--inner-r);
    overflow: hidden;
    background: var(--bg);
    display: flex;
    justify-content: center;
  }
  .vp-stage.phone-bg { padding: 10px 0; }
  .vp-scaler {
    position: relative;
    overflow: hidden;
    background: #fff;
    height: 100%;
    flex-shrink: 0;
  }
  .vp-stage.phone-bg .vp-scaler {
    border: 1px solid var(--border-strong);
    border-radius: 12px;
  }
  .vp-scaler iframe {
    border: 0;
    display: block;
    background: #fff;
    transform-origin: top left;
  }
  .loading-veil {
    position: absolute; inset: 0;
    background: rgba(246, 246, 244, 0.72);
    display: flex; align-items: center; justify-content: center;
    font-size: 13px; font-weight: 600; color: var(--ink);
    z-index: 4;
  }

  .slider-outer {
    position: relative;
    height: min(74vh, 740px);
    min-height: 480px;
    border: 1px solid var(--border);
    border-radius: var(--inner-r);
    overflow: hidden;
    background: var(--bg);
    display: flex;
    justify-content: center;
    user-select: none;
  }
  .slider-box {
    position: relative;
    height: 100%;
    overflow: hidden;
    background: #fff;
    flex-shrink: 0;
  }
  .slider-layer { position: absolute; inset: 0; overflow: hidden; }
  .slider-layer.after { clip-path: inset(0 calc(100% - var(--pos, 50%)) 0 0); }
  .slider-layer iframe { border: 0; display: block; background: #fff; transform-origin: top left; pointer-events: none; }
  .slider-line { position: absolute; top: 0; bottom: 0; left: var(--pos, 50%); width: 2px; background: var(--ink); transform: translateX(-1px); pointer-events: none; z-index: 3; }
  .slider-knob {
    position: absolute; top: 50%; left: var(--pos, 50%); transform: translate(-50%, -50%);
    width: 32px; height: 32px; border-radius: 50%; background: var(--ink); color: #fff;
    display: grid; place-items: center; font-size: 12px; font-weight: 700; pointer-events: none; z-index: 3;
  }
  .slider-tag {
    position: absolute; top: 10px; padding: 3px 8px; border-radius: 6px;
    background: rgba(21, 23, 26, 0.82); color: #fff; font-size: 12px; font-weight: 600; pointer-events: none; z-index: 3;
  }
  .slider-tag.left { left: 10px; }
  .slider-tag.right { right: 10px; }
  .slider-range { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: ew-resize; z-index: 4; }
  .slider-scroll-bar {
    display: flex; align-items: center; gap: 10px; margin-top: 8px; font-size: 12px; color: var(--muted);
  }
  .slider-scroll-bar input { flex: 1; }

  /* HTML / CSS / Source Diff view */
  .diff-panels { display: grid; gap: 14px; padding: 4px 2px; min-width: 0; }
  .diff-block { min-width: 0; }
  .diff-block h2 { font-size: 14px; font-weight: 700; margin-bottom: 6px; }
  .diff-pre {
    margin: 0; padding: 10px 12px; border-radius: var(--inner-r);
    border: 1px solid var(--border); background: #fafaf8;
    font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
    overflow-x: auto; max-height: 420px; overflow-y: auto; max-width: 100%;
    font-variant-numeric: tabular-nums;
  }
  .diff-line { display: block; white-space: pre; padding: 0 6px; margin: 0 -6px; border-radius: 3px; }
  .diff-line.add { background: var(--accept-bg); color: var(--accept-ink); }
  .diff-line.del { background: var(--decline-bg); color: var(--decline-ink); }
  .diff-line.hunk { color: var(--muted); font-weight: 600; margin-top: 4px; }
  .table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: var(--inner-r); }
  .style-table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
  .style-table th, .style-table td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--border); }
  .style-table tr:last-child td { border-bottom: 0; }
  .style-table th { font-size: 12px; color: var(--muted); font-weight: 600; background: #fafaf8; }
  .style-table code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; word-break: break-word; }

  .summary-grid { display: grid; grid-template-columns: minmax(300px, 420px) 1fr; gap: 14px; margin-top: 12px; align-items: start; }
  @media (max-width: 960px) { .summary-grid { grid-template-columns: 1fr; } }
  .summary-card {
    background: var(--surface); border: 1px solid var(--border);
    border-radius: var(--card-r); padding: 16px;
  }
  .summary-counts { font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; margin-bottom: 12px; }
  .summary-list { list-style: none; padding: 0; border-top: 1px solid var(--border); }
  .summary-row {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    width: 100%; padding: 9px 8px; margin: 0 -8px; border: 0; border-bottom: 1px solid var(--border);
    background: transparent; text-align: left; border-radius: var(--inner-r);
    transition: background-color 120ms ease;
  }
  .summary-row:hover { background: var(--bg); }
  .summary-row .row-title { font-weight: 600; font-size: 14px; }
  .summary-row .row-note { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .badge { font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 6px; white-space: nowrap; }
  .badge.accepted { background: var(--accept-bg); color: var(--accept-ink); }
  .badge.declined { background: var(--decline-bg); color: var(--decline-ink); }
  .badge.pending { background: var(--subtle); color: var(--muted); }
  .overall { margin-top: 14px; }
  .overall label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
  .overall textarea {
    width: 100%; min-height: 64px; padding: 8px 10px; resize: vertical;
    border: 1px solid var(--border-strong); border-radius: var(--inner-r); background: var(--surface);
  }
  .empty { padding: 28px; text-align: center; color: var(--muted); font-size: 13px; }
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
const BOOT = ${safeBootstrap};
const LIVE = Boolean(BOOT.live);
const ICON_PC = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="9" rx="1.5"/><path d="M5.5 14h5M8 11.5V14"/></svg>';
const ICON_PHONE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="4" y="1.5" width="8" height="13" rx="1.5"/><path d="M7 12h2"/></svg>';

const state = {
  idx: 0,
  viewport: BOOT.viewports[0] || '1440x900',
  mode: 'sbs', // sbs | slider | html
  highlight: true,
  autoFocus: true,
  sliderPos: 50,
  sliderScroll: 0,
  noteOpen: false,
  decisions: Object.fromEntries(BOOT.steps.map((s) => {
    const saved = BOOT.decisions?.[s.id];
    return [s.id, { status: saved?.status || 'pending', note: saved?.note || '' }];
  })),
  generalNote: BOOT.generalNote || '',
  stepData: null,
  summaryData: null,
  loading: false,
  reqSeq: 0,
};

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function setBanner(kind, text) {
  const el = document.getElementById('banner');
  el.className = kind ? 'banner ' + kind : 'banner';
  el.textContent = text || '';
}

async function saveDecisionServer(patch) {
  if (!LIVE) return;
  try {
    await fetch('/api/decision', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    });
  } catch {}
}

function buildResult() {
  const items = BOOT.steps.map((s) => ({
    id: s.id,
    rule: s.rule,
    title: s.title,
    file: s.files?.[0] || '',
    files: s.files || [],
    status: state.decisions[s.id].status,
    note: state.decisions[s.id].note.trim(),
  }));
  return {
    target: BOOT.target,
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

function renderDiffPre(text) {
  if (!text || !text.trim()) return '<div class="empty">No changes</div>';
  const rows = text.replace(/\\n$/, '').split('\\n').map((line) => {
    const cls = line.startsWith('+') && !line.startsWith('+++') ? 'add'
      : line.startsWith('-') && !line.startsWith('---') ? 'del'
      : line.startsWith('@@') ? 'hunk' : '';
    return '<span class="diff-line ' + cls + '">' + esc(line) + '</span>';
  }).join('');
  return '<pre class="diff-pre">' + rows + '</pre>';
}

function frameUrl(stateKey, vp, side) {
  if (LIVE) return '/frame/' + encodeURIComponent(stateKey) + '/' + encodeURIComponent(vp) + '?side=' + side;
  return '';
}

function applyFrameHtml(iframe, stateKey, vp, side) {
  if (LIVE) {
    const url = frameUrl(stateKey, vp, side);
    if (iframe.dataset.src !== url) {
      iframe.dataset.src = url;
      iframe.src = url;
    }
  } else {
    const html = BOOT.staticStates?.[stateKey]?.[vp]?.html || '';
    const key = stateKey + ':' + vp + ':' + side;
    if (iframe.dataset.src !== key) {
      iframe.dataset.src = key;
      iframe.srcdoc = html;
    }
  }
}

function sizeFrames() {
  const vpW = Number(state.viewport.split('x')[0]) || 1440;
  const isPhone = vpW < 700;
  document.querySelectorAll('.vp-stage').forEach((box) => {
    const scaler = box.querySelector('.vp-scaler');
    const iframe = box.querySelector('iframe');
    if (!scaler || !iframe) return;
    const availW = Math.max(160, box.clientWidth - (isPhone ? 20 : 0));
    const availH = Math.max(240, box.clientHeight - (isPhone ? 20 : 0));
    const scale = Math.min(1, availW / vpW);
    scaler.style.width = Math.round(vpW * scale) + 'px';
    scaler.style.height = availH + 'px';
    iframe.style.width = vpW + 'px';
    iframe.style.height = Math.round(availH / scale) + 'px';
    iframe.style.transform = 'scale(' + scale + ')';
  });
  document.querySelectorAll('.slider-outer').forEach((outer) => {
    const box = outer.querySelector('.slider-box');
    if (!box) return;
    const availW = Math.max(160, outer.clientWidth - (isPhone ? 20 : 0));
    const availH = Math.max(240, outer.clientHeight);
    const scale = Math.min(1, availW / vpW);
    box.style.width = Math.round(vpW * scale) + 'px';
    box.querySelectorAll('iframe').forEach((iframe) => {
      iframe.style.width = vpW + 'px';
      iframe.style.height = Math.round(availH / scale) + 'px';
      iframe.style.transform = 'scale(' + scale + ')';
    });
  });
}

window.addEventListener('resize', sizeFrames);

// Sync scroll & highlights between live Before / After iframes
window.addEventListener('message', (e) => {
  const msg = e.data;
  if (!msg || typeof msg !== 'object') return;
  const bFrame = document.getElementById('frame-before');
  const aFrame = document.getElementById('frame-after');
  if (msg.type === 'unslop:scroll') {
    const other = msg.side === 'before' ? aFrame : bFrame;
    if (other && other.contentWindow) {
      other.contentWindow.postMessage({ type: 'unslop:scrollTo', scrollY: msg.scrollY }, '*');
    }
  } else if (msg.type === 'unslop:ready') {
    pushFrameOverlay(msg.side);
  }
});

function currentViewInfo() {
  const payload = state.idx >= BOOT.steps.length ? state.summaryData : state.stepData;
  return payload?.views?.[state.viewport] || null;
}

function pushFrameOverlay(onlySide = null) {
  const info = currentViewInfo();
  if (!info) return;
  const diff = info.diff;
  const scrollY = state.autoFocus && diff?.focusRange ? diff.focusRange.y0 : 0;
  const targets = [
    ['before', document.getElementById('frame-before'), diff?.beforeHighlights || []],
    ['after', document.getElementById('frame-after'), diff?.afterHighlights || []],
  ];
  for (const [side, iframe, selectors] of targets) {
    if (onlySide && onlySide !== side) continue;
    if (!iframe || !iframe.contentWindow) continue;
    iframe.contentWindow.postMessage({ type: 'unslop:highlights', selectors, show: state.highlight }, '*');
    if (state.autoFocus && diff?.focusRange) {
      iframe.contentWindow.postMessage({ type: 'unslop:scrollTo', scrollY }, '*');
    }
  }
}

async function fetchStep(idx) {
  const seq = ++state.reqSeq;
  state.loading = true;
  renderChrome();
  if (LIVE) {
    renderLoadingVeil();
    try {
      const r = await fetch('/api/step/' + idx);
      const data = await r.json();
      if (seq !== state.reqSeq) return;
      state.stepData = data;
      state.loading = false;
      if (data.conflict?.length) {
        setBanner('warn', 'Conflict without earlier declined change (' + data.conflict[0].reason + '). Showing original recording.');
      } else {
        setBanner('', '');
      }
      renderStage();
    } catch {
      if (seq !== state.reqSeq) return;
      state.loading = false;
      setBanner('err', 'Lost connection to the live review server.');
      renderStage();
    }
  } else {
    const s = BOOT.steps[idx];
    state.stepData = BOOT.staticStepData?.[idx] || {
      step: s,
      beforeKey: s.recordedBeforeKey,
      afterKey: s.recordedAfterKey,
      appliedPrior: [],
      excludedPrior: [],
      rebased: false,
      views: {},
    };
    state.loading = false;
    renderStage();
  }
}

async function fetchSummary() {
  const seq = ++state.reqSeq;
  state.loading = true;
  renderChrome();
  if (LIVE) {
    try {
      const r = await fetch('/api/summary');
      const data = await r.json();
      if (seq !== state.reqSeq) return;
      state.summaryData = data;
      state.loading = false;
      renderStage();
    } catch {
      if (seq !== state.reqSeq) return;
      state.loading = false;
      renderStage();
    }
  } else {
    state.loading = false;
    state.summaryData = null;
    renderStage();
  }
}

function renderLoadingVeil() {
  const stage = document.getElementById('stage');
  if (!stage.querySelector('.viewer')) {
    stage.innerHTML = '<div class="viewer"><div class="vp-stage"><div class="loading-veil">Updating live preview…</div></div></div>';
    return;
  }
  stage.querySelectorAll('.vp-stage, .slider-outer').forEach((el) => {
    if (!el.querySelector('.loading-veil')) {
      const d = document.createElement('div');
      d.className = 'loading-veil';
      d.textContent = 'Updating live preview…';
      el.appendChild(d);
    }
  });
}

async function decide(status) {
  const s = BOOT.steps[state.idx];
  if (!s) return;
  const d = state.decisions[s.id];
  d.status = d.status === status ? 'pending' : status;
  await saveDecisionServer({ id: s.id, status: d.status, note: d.note });
  if (d.status !== 'pending') {
    state.noteOpen = false;
    state.idx = Math.min(BOOT.steps.length, state.idx + 1);
  }
  loadCurrent();
}

function goTo(i) {
  state.idx = Math.max(0, Math.min(BOOT.steps.length, i));
  const s = BOOT.steps[state.idx];
  state.noteOpen = Boolean(s && state.decisions[s.id].note.trim());
  loadCurrent();
}

function loadCurrent() {
  if (state.idx >= BOOT.steps.length) fetchSummary();
  else fetchStep(state.idx);
}

async function copyFeedback(btn) {
  const md = formatMarkdown(buildResult());
  try { await navigator.clipboard.writeText(md); } catch {
    const ta = document.createElement('textarea');
    ta.value = md; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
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

async function finishReview(btn) {
  btn.disabled = true;
  btn.textContent = 'Applying…';
  try {
    const r = await fetch('/api/finish', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildResult()),
    });
    const out = await r.json();
    if (!r.ok || !out.ok) throw new Error(out.error || 'Failed to finish review');
    setBanner('ok', 'Applied accepted changes and reverted declined ones (' + (out.touched?.length || 0) + ' file' + (out.touched?.length === 1 ? '' : 's') + ' updated). You can close this tab and return to your agent.');
    btn.textContent = 'Finished';
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Finish review';
    setBanner('err', e.message || 'Could not apply changes. Use Copy feedback instead.');
  }
}

function renderPills() {
  const wrap = document.getElementById('pills');
  const stepPills = BOOT.steps.map((s, i) => {
    const d = state.decisions[s.id];
    const cls = ['pill', d.status !== 'pending' ? d.status : '', i === state.idx ? 'current' : '', d.note.trim() ? 'has-note' : ''].filter(Boolean).join(' ');
    return '<button type="button" class="' + cls + '" data-i="' + i + '" title="' + esc(s.title) + '">' + (i + 1) + '</button>';
  }).join('');
  const sumCls = ['pill', state.idx === BOOT.steps.length ? 'current' : ''].filter(Boolean).join(' ');
  wrap.innerHTML = stepPills + '<button type="button" class="' + sumCls + '" data-i="' + BOOT.steps.length + '">Summary</button>';
  wrap.querySelectorAll('button').forEach((b) => { b.onclick = () => goTo(Number(b.dataset.i)); });
}

function renderControls() {
  const vc = document.getElementById('view-controls');
  const vpBtns = BOOT.viewports.map((vp) => {
    const w = Number(vp.split('x')[0]) || 0;
    const isPhone = w < 700;
    const label = isPhone ? ICON_PHONE + ' Phone' : ICON_PC + ' PC';
    return '<button type="button" data-vp="' + esc(vp) + '" aria-pressed="' + (state.viewport === vp) + '" title="' + esc(vp) + '">' + label + '</button>';
  }).join('');

  vc.innerHTML =
    '<div class="seg" role="group" aria-label="Device viewport">' + vpBtns + '</div>' +
    '<div class="seg" role="group" aria-label="View mode">' +
      '<button type="button" data-m="sbs" aria-pressed="' + (state.mode === 'sbs') + '">Side by side</button>' +
      '<button type="button" data-m="slider" aria-pressed="' + (state.mode === 'slider') + '">Slider</button>' +
      '<button type="button" data-m="html" aria-pressed="' + (state.mode === 'html') + '">HTML diff</button>' +
    '</div>' +
    (state.mode === 'sbs'
      ? '<button type="button" class="toggle-btn" id="hi-btn" aria-pressed="' + state.highlight + '">Highlight diff</button>'
      : '');

  vc.querySelectorAll('[data-vp]').forEach((b) => {
    b.onclick = () => { state.viewport = b.dataset.vp; renderControls(); renderStage(); };
  });
  vc.querySelectorAll('[data-m]').forEach((b) => {
    b.onclick = () => { state.mode = b.dataset.m; renderControls(); renderStage(); };
  });
  const hiBtn = vc.querySelector('#hi-btn');
  if (hiBtn) {
    hiBtn.onclick = () => { state.highlight = !state.highlight; renderControls(); pushFrameOverlay(); };
  }
}

function renderChrome() {
  renderPills();
  renderControls();
  const top = document.getElementById('top-actions');
  const noteBar = document.getElementById('note-bar');

  if (state.idx >= BOOT.steps.length) {
    document.getElementById('counter').textContent = 'Summary';
    document.getElementById('title').textContent = 'Finish review';
    document.getElementById('meta').textContent = BOOT.target || '';
    noteBar.className = 'note-bar';
    top.innerHTML =
      '<button type="button" class="btn" id="accept-rest">Accept remaining</button>' +
      '<button type="button" class="btn" id="dl-btn">Download JSON</button>' +
      '<button type="button" class="btn' + (LIVE ? '' : ' primary') + '" id="copy-btn">Copy feedback</button>' +
      (LIVE ? '<button type="button" class="btn primary" id="finish-btn">Finish review</button>' : '');
    top.querySelector('#accept-rest').onclick = async () => {
      const bulk = {};
      for (const s of BOOT.steps) {
        if (state.decisions[s.id].status === 'pending') {
          state.decisions[s.id].status = 'accepted';
          bulk[s.id] = 'accepted';
        }
      }
      await saveDecisionServer({ bulk });
      loadCurrent();
    };
    top.querySelector('#dl-btn').onclick = downloadJson;
    top.querySelector('#copy-btn').onclick = (e) => copyFeedback(e.currentTarget);
    const fBtn = top.querySelector('#finish-btn');
    if (fBtn) fBtn.onclick = () => finishReview(fBtn);
    return;
  }

  const s = BOOT.steps[state.idx];
  const d = state.decisions[s.id];
  document.getElementById('counter').textContent = (state.idx + 1) + ' / ' + BOOT.steps.length;
  document.getElementById('title').textContent = s.title;
  const metaParts = [];
  if (s.rule) metaParts.push('#' + s.rule);
  if (s.files?.length) metaParts.push('<code>' + esc(s.files.join(', ')) + '</code>');
  document.getElementById('meta').innerHTML = metaParts.join(' · ');

  top.innerHTML =
    '<button type="button" class="btn accept" id="accept-btn" aria-pressed="' + (d.status === 'accepted') + '">Accept <span class="kbd">A</span></button>' +
    '<button type="button" class="btn decline" id="decline-btn" aria-pressed="' + (d.status === 'declined') + '">Decline <span class="kbd">D</span></button>' +
    '<button type="button" class="btn note" id="note-btn" aria-pressed="' + (state.noteOpen || Boolean(d.note.trim())) + '">' + (d.note.trim() ? 'Note (1)' : 'Note') + ' <span class="kbd">N</span></button>' +
    '<button type="button" class="btn primary" id="done-btn">Finish</button>';

  top.querySelector('#accept-btn').onclick = () => decide('accepted');
  top.querySelector('#decline-btn').onclick = () => decide('declined');
  top.querySelector('#note-btn').onclick = () => {
    state.noteOpen = !state.noteOpen;
    renderChrome();
    if (state.noteOpen) document.getElementById('note-input').focus();
  };
  top.querySelector('#done-btn').onclick = () => goTo(BOOT.steps.length);

  const noteInput = document.getElementById('note-input');
  noteBar.className = 'note-bar' + (state.noteOpen || d.note.trim() ? ' open' : '');
  if (noteInput.value !== d.note) noteInput.value = d.note;
  noteInput.oninput = () => {
    d.note = noteInput.value;
    state.noteOpen = true;
    saveDecisionServer({ id: s.id, status: d.status, note: d.note });
    renderPills();
    const nb = document.getElementById('note-btn');
    if (nb) nb.innerHTML = (d.note.trim() ? 'Note (1)' : 'Note') + ' <span class="kbd">N</span>';
  };
}

function renderViewer(payload, labels) {
  const vp = state.viewport;
  const info = payload?.views?.[vp];
  if (!info) return '<div class="viewer"><div class="empty">No preview available for ' + esc(vp) + '.</div></div>';

  const vpW = Number(vp.split('x')[0]) || 1440;
  const isPhone = vpW < 700;
  const diff = info.diff || {};
  const m = diff.metricsDelta;
  const rd = diff.rulesDelta;

  const statusParts = [];
  if (payload.conflict?.length) {
    statusParts.push('<span class="rebase-tag">Original recording</span>');
  } else if (payload.excludedPrior?.length) {
    statusParts.push('<span class="rebase-tag">Live without ' + payload.excludedPrior.map((id) => '#' + id).join(', ') + '</span>');
  } else if (LIVE && state.idx < BOOT.steps.length && payload.appliedPrior?.length) {
    statusParts.push('<span class="col-sub">Built on accepted: ' + payload.appliedPrior.map((id) => '#' + id).join(', ') + '</span>');
  }
  const metricsParts = [];
  if (m) {
    const fmt = (pair, u = '') => pair[0] === pair[1] ? pair[1] + u : pair[0] + u + ' → ' + pair[1] + u;
    metricsParts.push('<span>Words <strong>' + fmt(m.words) + '</strong></span>');
    metricsParts.push('<span>Fonts <strong>' + fmt(m.fontSizes) + '</strong></span>');
    metricsParts.push('<span>Height <strong>' + fmt(m.height, 'px') + '</strong></span>');
  }
  if (rd?.fixed?.length) metricsParts.push('<span>Fixed <strong>' + rd.fixed.map((r) => '#' + r).join(' ') + '</strong></span>');
  if (rd?.introduced?.length) metricsParts.push('<span>New issues <strong>' + rd.introduced.map((r) => '#' + r).join(' ') + '</strong></span>');

  const topBar = '<div class="viewer-bar"><div class="viewer-status">' + statusParts.join('') + '</div><div class="delta-metrics">' + metricsParts.join('') + '</div></div>';

  if (state.mode === 'html') {
    const styleMods = (diff.changed?.modified || []).filter((x) => x.changes?.length);
    const styleTable = styleMods.length
      ? '<div class="diff-block"><h2>Computed style & text changes (' + esc(vp) + ')</h2><div class="table-wrap"><table class="style-table"><thead><tr><th>Element</th><th>Property</th><th>Before</th><th>After</th></tr></thead><tbody>' +
        styleMods.slice(0, 20).flatMap((el) => el.changes.slice(0, 4).map((c) =>
          '<tr><td><code>' + esc(el.selector) + '</code></td><td>' + esc(c.prop) + '</td><td><code>' + esc(c.before || 'none') + '</code></td><td><code>' + esc(c.after || 'none') + '</code></td></tr>'
        )).join('') + '</tbody></table></div></div>'
      : '';
    const srcBlock = payload.step?.sourceDiff
      ? '<div class="diff-block"><h2>Source patch</h2>' + renderDiffPre(payload.step.sourceDiff) + '</div>'
      : '';
    return '<div class="viewer">' + topBar + '<div class="diff-panels">' +
      '<div class="diff-block"><h2>Rendered HTML diff (' + esc(vp) + ')</h2>' + renderDiffPre(diff.htmlDiff) + '</div>' +
      (diff.cssDiff ? '<div class="diff-block"><h2>Rendered CSS diff (' + esc(vp) + ')</h2>' + renderDiffPre(diff.cssDiff) + '</div>' : '') +
      styleTable +
      srcBlock +
      '</div></div>';
  }

  if (state.mode === 'slider') {
    const maxScroll = Math.max(0, Math.max(info.beforeHeight || 0, info.afterHeight || 0) - 500);
    return '<div class="viewer">' + topBar +
      '<div class="slider-outer" id="slider-wrap" style="--pos:' + state.sliderPos + '%">' +
        '<div class="slider-box">' +
          '<div class="slider-layer"><iframe id="frame-before" title="Before preview" sandbox="allow-same-origin allow-scripts"></iframe></div>' +
          '<div class="slider-layer after"><iframe id="frame-after" title="After preview" sandbox="allow-same-origin allow-scripts"></iframe></div>' +
          '<span class="slider-tag left">' + esc(labels.after) + '</span><span class="slider-tag right">' + esc(labels.before) + '</span>' +
          '<div class="slider-line"></div><div class="slider-knob" aria-hidden="true">||</div>' +
          '<input class="slider-range" type="range" min="0" max="100" value="' + state.sliderPos + '" aria-label="Reveal after preview">' +
        '</div>' +
      '</div>' +
      (maxScroll > 20 ? '<div class="slider-scroll-bar"><label for="slider-y">Scroll</label><input id="slider-y" type="range" min="0" max="' + maxScroll + '" value="' + Math.min(state.sliderScroll, maxScroll) + '"></div>' : '') +
    '</div>';
  }

  return '<div class="viewer">' + topBar + '<div class="sbs">' +
    '<div><div class="col-head"><span>' + esc(labels.before) + '</span><span class="col-sub">' + esc(labels.beforeSub || '') + '</span></div>' +
      '<div class="vp-stage' + (isPhone ? ' phone-bg' : '') + '"><div class="vp-scaler"><iframe id="frame-before" title="Before preview" sandbox="allow-same-origin allow-scripts"></iframe></div></div></div>' +
    '<div><div class="col-head"><span>' + esc(labels.after) + '</span><span class="col-sub">' + esc(labels.afterSub || '') + '</span></div>' +
      '<div class="vp-stage' + (isPhone ? ' phone-bg' : '') + '"><div class="vp-scaler"><iframe id="frame-after" title="After preview" sandbox="allow-same-origin allow-scripts"></iframe></div></div></div>' +
  '</div></div>';
}

function wireViewerFrames(payload) {
  if (!payload || state.mode === 'html') return;
  const bFrame = document.getElementById('frame-before');
  const aFrame = document.getElementById('frame-after');
  if (bFrame) applyFrameHtml(bFrame, payload.beforeKey, state.viewport, 'before');
  if (aFrame) applyFrameHtml(aFrame, payload.afterKey, state.viewport, 'after');
  sizeFrames();

  const range = document.querySelector('.slider-range');
  const wrap = document.getElementById('slider-wrap');
  if (range && wrap) {
    range.oninput = () => { state.sliderPos = Number(range.value); wrap.style.setProperty('--pos', state.sliderPos + '%'); };
  }
  const scrollRange = document.getElementById('slider-y');
  if (scrollRange) {
    scrollRange.oninput = () => {
      state.sliderScroll = Number(scrollRange.value);
      [bFrame, aFrame].forEach((f) => f?.contentWindow?.postMessage({ type: 'unslop:scrollTo', scrollY: state.sliderScroll }, '*'));
    };
  }
}

function renderStage() {
  renderChrome();
  const stage = document.getElementById('stage');

  if (state.idx >= BOOT.steps.length) {
    const res = buildResult();
    const s = res.summary;
    const rows = res.items.map((item, i) => {
      const label = item.status === 'accepted' ? 'Accepted' : item.status === 'declined' ? 'Declined' : 'Undecided';
      return '<li><button type="button" class="summary-row" data-i="' + i + '">' +
        '<div><div class="row-title">' + (i + 1) + '. ' + esc(item.title) + '</div>' +
        (item.note ? '<div class="row-note">' + esc(item.note) + '</div>' : '') + '</div>' +
        '<span class="badge ' + item.status + '">' + label + '</span>' +
      '</button></li>';
    }).join('');

    const previewHtml = state.summaryData
      ? renderViewer(state.summaryData, { before: 'Original', after: 'Final accepted', beforeSub: 'Baseline', afterSub: s.accepted + ' accepted' })
      : '<div class="viewer"><div class="empty">' + (state.loading ? 'Building combined preview…' : 'Review summary') + '</div></div>';

    stage.innerHTML = '<div class="summary-grid">' +
      '<div class="summary-card">' +
        '<p class="summary-counts">' + s.accepted + ' accepted, ' + s.declined + ' declined' + (s.pending ? ', ' + s.pending + ' undecided' : '') + (s.withNotes ? ', ' + s.withNotes + ' notes' : '') + '</p>' +
        '<ul class="summary-list">' + rows + '</ul>' +
        '<div class="overall"><label for="overall-note">Overall notes</label>' +
        '<textarea id="overall-note" placeholder="Optional note for the agent">' + esc(state.generalNote) + '</textarea></div>' +
      '</div>' +
      '<div>' + previewHtml + '</div>' +
    '</div>';

    stage.querySelectorAll('.summary-row').forEach((b) => { b.onclick = () => goTo(Number(b.dataset.i)); });
    stage.querySelector('#overall-note').oninput = (e) => {
      state.generalNote = e.target.value;
      saveDecisionServer({ generalNote: state.generalNote });
    };
    if (state.summaryData) wireViewerFrames(state.summaryData);
    return;
  }

  const payload = state.stepData;
  if (!payload) {
    stage.innerHTML = '<div class="viewer"><div class="vp-stage"><div class="loading-veil">Loading preview…</div></div></div>';
    return;
  }
  const beforeSub = payload.conflict?.length
    ? 'Original before'
    : payload.appliedPrior?.length ? 'With ' + payload.appliedPrior.map((id) => '#' + id).join(', ') : 'Baseline';
  const afterSub = '+ #' + payload.step.id;
  stage.innerHTML = renderViewer(payload, { before: 'Before', after: 'After', beforeSub, afterSub });
  wireViewerFrames(payload);
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (['TEXTAREA', 'INPUT'].includes(document.activeElement?.tagName)) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); goTo(state.idx - 1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); goTo(state.idx + 1); }
  else if (e.key.toLowerCase() === 'v' && BOOT.viewports.length > 1) {
    e.preventDefault();
    const next = (BOOT.viewports.indexOf(state.viewport) + 1) % BOOT.viewports.length;
    state.viewport = BOOT.viewports[next];
    renderControls();
    renderStage();
  } else if (e.key === '1') { state.mode = 'sbs'; renderControls(); renderStage(); }
  else if (e.key === '2') { state.mode = 'slider'; renderControls(); renderStage(); }
  else if (e.key === '3') { state.mode = 'html'; renderControls(); renderStage(); }
  else if (state.idx < BOOT.steps.length) {
    if (e.key.toLowerCase() === 'a') { e.preventDefault(); decide('accepted'); }
    else if (e.key.toLowerCase() === 'd') { e.preventDefault(); decide('declined'); }
    else if (e.key.toLowerCase() === 'n') {
      e.preventDefault();
      state.noteOpen = true;
      renderChrome();
      document.getElementById('note-input').focus();
    }
  }
});

loadCurrent();
</script>
</body>
</html>
`;
}

// ---------- Live Review Server ----------
export async function serveLiveReview(sessionDir, opt = {}, { openBrowser } = {}) {
  sessionDir = resolve(sessionDir);
  const loaded = loadSessionFull(sessionDir);
  if (!loaded) throw new Error(`No live review session found in ${sessionDir}`);

  const materializer = createMaterializer(sessionDir, { openBrowser, cdp: opt.cdp });
  const { session, steps } = materializer;
  const decisionsPath = join(sessionDir, 'decisions.json');
  const finalDecisionsPath = join(sessionDir, 'review-decisions.json');
  const finalMdPath = join(sessionDir, 'review-decisions.md');
  const htmlFile = resolve(opt.out || join(sessionDir, 'review.html'));

  const savedDecisions = readJson(decisionsPath, { decisions: {}, generalNote: '' });
  const decisions = Object.fromEntries(steps.map((s) => [
    s.id,
    {
      status: savedDecisions.decisions?.[s.id]?.status || 'pending',
      note: savedDecisions.decisions?.[s.id]?.note || '',
    },
  ]));
  let generalNote = savedDecisions.generalNote || '';

  const persistDecisions = () => writeJson(decisionsPath, { decisions, generalNote });

  const buildViewPayload = (beforeRes, afterRes) => {
    const out = {};
    for (const vp of session.viewports) {
      const bv = beforeRes.views?.[vp];
      const av = afterRes.views?.[vp];
      if (!bv || !av) continue;
      out[vp] = {
        width: av.width,
        height: av.height,
        label: av.label,
        beforeHeight: bv.scrollHeight,
        afterHeight: av.scrollHeight,
        diff: computeSnapshotDiff(bv, av),
      };
    }
    return out;
  };

  // Write standalone static HTML fallback as well
  const writeStaticFallback = () => {
    const staticStates = materializer.exportStaticBundle();
    const staticStepData = steps.map((s) => {
      const bv = { views: staticStates[s.recordedBeforeKey] || {} };
      const av = { views: staticStates[s.recordedAfterKey] || {} };
      return {
        step: { id: s.id, index: s.index, rule: s.rule, title: s.title, files: s.files, sourceDiff: s.sourceDiff },
        beforeKey: s.recordedBeforeKey,
        afterKey: s.recordedAfterKey,
        appliedPrior: [],
        excludedPrior: [],
        rebased: false,
        views: buildViewPayload(bv, av),
      };
    });
    const html = renderLiveUiHtml({
      live: false,
      target: session.target,
      viewports: session.viewports,
      steps: steps.map(({ id, index, rule, title, files, recordedBeforeKey, recordedAfterKey }) => ({
        id, index, rule, title, files, recordedBeforeKey, recordedAfterKey,
      })),
      decisions,
      generalNote,
      staticStates,
      staticStepData,
    });
    mkdirSync(dirname(htmlFile), { recursive: true });
    writeFileSync(htmlFile, html, 'utf8');
  };

  writeStaticFallback();
  if (opt.static) {
    await materializer.close();
    return { htmlFile, decisionsFile: finalDecisionsPath, staticOnly: true };
  }

  const liveHtml = renderLiveUiHtml({
    live: true,
    target: session.target,
    viewports: session.viewports,
    steps: steps.map(({ id, index, rule, title, files, recordedBeforeKey, recordedAfterKey }) => ({
      id, index, rule, title, files, recordedBeforeKey, recordedAfterKey,
    })),
    decisions,
    generalNote,
  });

  const targetOrigin = session.targetType === 'url' ? new URL(session.targetUrl).origin : '';
  const assetsDir = join(sessionDir, 'assets');

  const cleanupOnSignal = async () => {
    materializer.restoreIfUnfinished();
    await materializer.close();
    process.exit(130);
  };
  process.once('SIGINT', cleanupOnSignal);
  process.once('SIGTERM', cleanupOnSignal);

  const readBody = (req) => new Promise((ok, fail) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 2_000_000) req.destroy(); });
    req.on('end', () => { try { ok(JSON.parse(body || '{}')); } catch (e) { fail(e); } });
    req.on('error', fail);
  });

  return await new Promise((ok, fail) => {
    const server = createServer(async (req, res) => {
      try {
        const u = new URL(req.url, 'http://127.0.0.1');
        const path = u.pathname;

        if (req.method === 'GET' && path === '/') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(liveHtml);
          return;
        }

        if (req.method === 'GET' && path === '/api/session') {
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({
            target: session.target,
            targetType: session.targetType,
            viewports: session.viewports,
            steps: steps.map(({ id, index, rule, title, files }) => ({ id, index, rule, title, files })),
            decisions,
            generalNote,
          }));
          return;
        }

        if (req.method === 'POST' && path === '/api/decision') {
          const body = await readBody(req);
          if (body.id && decisions[body.id]) {
            if (['pending', 'accepted', 'declined'].includes(body.status)) decisions[body.id].status = body.status;
            if (typeof body.note === 'string') decisions[body.id].note = body.note;
          }
          if (body.bulk && typeof body.bulk === 'object') {
            for (const [id, st] of Object.entries(body.bulk)) {
              if (decisions[id] && ['pending', 'accepted', 'declined'].includes(st)) decisions[id].status = st;
            }
          }
          if (typeof body.generalNote === 'string') generalNote = body.generalNote;
          persistDecisions();
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, decisions }));
          return;
        }

        const stepMatch = req.method === 'GET' && path.match(/^\/api\/step\/(\d+)$/);
        if (stepMatch) {
          const idx = Number(stepMatch[1]);
          const step = steps[idx];
          if (!step) { res.writeHead(404).end('Step not found'); return; }

          const priorSteps = steps.slice(0, idx);
          const appliedPrior = priorSteps.filter((s) => decisions[s.id]?.status === 'accepted').map((s) => s.id);
          const excludedPrior = priorSteps.filter((s) => decisions[s.id]?.status === 'declined').map((s) => s.id);
          const beforeIds = appliedPrior;
          const afterIds = [...appliedPrior, step.id];

          let beforeRes = await materializer.ensureState(beforeIds);
          let afterRes = await materializer.ensureState(afterIds);
          let conflict = null;

          if (!beforeRes.ok || !afterRes.ok) {
            conflict = [...(beforeRes.conflicts || []), ...(afterRes.conflicts || [])];
            const origBeforeIds = steps.slice(0, idx).map((s) => s.id);
            const origAfterIds = [...origBeforeIds, step.id];
            beforeRes = await materializer.ensureState(origBeforeIds);
            afterRes = await materializer.ensureState(origAfterIds);
          }

          const payload = {
            step: { id: step.id, index: step.index, rule: step.rule, title: step.title, files: step.files, sourceDiff: step.sourceDiff },
            beforeKey: beforeRes.key,
            afterKey: afterRes.key,
            appliedPrior,
            excludedPrior,
            rebased: excludedPrior.length > 0,
            rebuiltLive: !beforeRes.fromCache || !afterRes.fromCache,
            conflict,
            views: buildViewPayload(beforeRes, afterRes),
          };
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(payload));
          return;
        }

        if (req.method === 'GET' && path === '/api/summary') {
          const acceptedIds = steps.filter((s) => decisions[s.id]?.status === 'accepted').map((s) => s.id);
          const declinedIds = steps.filter((s) => decisions[s.id]?.status === 'declined').map((s) => s.id);
          const baseRes = await materializer.ensureState([]);
          const finalRes = await materializer.ensureState(acceptedIds);
          const payload = {
            beforeKey: baseRes.key,
            afterKey: finalRes.ok ? finalRes.key : baseRes.key,
            appliedPrior: acceptedIds,
            excludedPrior: declinedIds,
            conflict: finalRes.ok ? null : finalRes.conflicts,
            views: finalRes.ok ? buildViewPayload(baseRes, finalRes) : {},
          };
          res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(payload));
          return;
        }

        const frameMatch = req.method === 'GET' && path.match(/^\/frame\/([a-zA-Z0-9_-]+)\/([0-9]+x[0-9]+)$/);
        if (frameMatch) {
          const html = readStateFrameHtml(sessionDir, frameMatch[1], frameMatch[2]);
          if (html === null) { res.writeHead(404).end('Frame not found'); return; }
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(injectFrameBridge(html));
          return;
        }

        const assetMatch = req.method === 'GET' && path.match(/^\/__assets\/([a-zA-Z0-9._-]+)$/);
        if (assetMatch) {
          const p = join(assetsDir, assetMatch[1]);
          if (!existsSync(p)) { res.writeHead(404).end('Asset not found'); return; }
          const mime = ASSET_TYPES[extname(p).toLowerCase()] || 'application/octet-stream';
          res.writeHead(200, { 'content-type': mime, 'cache-control': 'public, max-age=3600' }).end(readFileSync(p));
          return;
        }

        if (req.method === 'GET' && path.startsWith('/__proxy/') && targetOrigin) {
          const upstream = targetOrigin + path.slice('/__proxy'.length) + u.search;
          const up = await fetch(upstream, { signal: AbortSignal.timeout(5000) });
          const buf = Buffer.from(await up.arrayBuffer());
          res.writeHead(up.status, {
            'content-type': up.headers.get('content-type') || 'application/octet-stream',
            'cache-control': 'no-store',
          }).end(buf);
          return;
        }

        if (req.method === 'POST' && path === '/api/finish') {
          const body = await readBody(req);
          const acceptedIds = (body.items || []).filter((i) => i.status === 'accepted').map((i) => String(i.id));
          const applied = materializer.applyAccepted(acceptedIds);
          if (!applied.ok) {
            res.writeHead(409, { 'content-type': 'application/json' }).end(JSON.stringify({
              ok: false,
              error: `Could not merge accepted changes cleanly: ${applied.conflicts.map((c) => c.reason).join('; ')}`,
              conflicts: applied.conflicts,
            }));
            return;
          }

          // Include final combined HTML diff for the agent so it sees exact end state
          const baseRes = await materializer.ensureState([]);
          const finalRes = await materializer.ensureState(acceptedIds);
          const finalDiffs = finalRes.ok ? buildViewPayload(baseRes, finalRes) : {};
          const finalViewDiffs = Object.fromEntries(Object.entries(finalDiffs).map(([vp, v]) => [vp, v.diff]));

          const finalDecisionRecord = {
            ...body,
            appliedOnDisk: true,
            appliedStepIds: applied.appliedStepIds,
            touchedFiles: applied.touched,
          };
          const md = formatDecisionsMarkdown(finalDecisionRecord) +
            (Object.keys(finalViewDiffs).length ? '\n' + formatDiffForModel(finalViewDiffs, { title: 'Final combined HTML diff' }) : '');

          writeJson(finalDecisionsPath, finalDecisionRecord);
          writeFileSync(finalMdPath, md, 'utf8');

          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
            ok: true,
            touched: applied.touched,
            appliedStepIds: applied.appliedStepIds,
          }));

          setTimeout(async () => {
            process.off('SIGINT', cleanupOnSignal);
            process.off('SIGTERM', cleanupOnSignal);
            await materializer.close();
            server.closeAllConnections();
            server.close(() => ok({
              htmlFile,
              decisionsFile: finalDecisionsPath,
              decisions: finalDecisionRecord,
              md,
              touched: applied.touched,
            }));
          }, 200);
          return;
        }

        res.writeHead(404).end('Not found');
      } catch (e) {
        res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: e.message }));
      }
    });

    server.on('error', async (err) => {
      process.off('SIGINT', cleanupOnSignal);
      process.off('SIGTERM', cleanupOnSignal);
      materializer.restoreIfUnfinished();
      await materializer.close();
      fail(err);
    });

    const port = opt.port ? Number(opt.port) : 0;
    server.listen(port, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      console.log(`Live review server: ${url} (${steps.length} change${steps.length === 1 ? '' : 's'})`);
      console.log(`Viewports:          ${session.viewports.join(', ')} (toggle PC / Phone in UI or press V)`);
      console.log(`Static snapshot:    ${htmlFile}`);
      console.log('Accept (A) / Decline (D) / Note (N) — declined changes live-update out of later previews...');
      if (opt.onReady) opt.onReady({ url, port: server.address().port, server, close: async () => {
        process.off('SIGINT', cleanupOnSignal);
        process.off('SIGTERM', cleanupOnSignal);
        materializer.restoreIfUnfinished();
        await materializer.close();
        server.closeAllConnections();
        server.close();
      } });
      if (!opt['no-open']) openUrl(url);
    });
  });
}

// ---------- Legacy Screenshot Deck Support (review.json or <before-dir> <after-dir>) ----------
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
      label: w && w < 700 ? `Phone (${v.viewport})` : `PC (${v.viewport})`,
      srcs: (v.files?.clean || []).map((f) => imgDataUri(join(abs, f))).filter(Boolean),
    };
  }).filter((v) => v.srcs.length);
}

function pairViews(beforeShots, afterShots) {
  const list = afterShots.length ? afterShots : beforeShots;
  return list.map((a, idx) => {
    const b = beforeShots.find((x) => x.viewport === a.viewport) || beforeShots[idx] || { srcs: [] };
    return { viewport: a.viewport, label: a.label, before: b.srcs, after: afterShots.length ? a.srcs : [] };
  });
}

function loadLegacyManifest(targetOrBefore, maybeAfter, opt, rules) {
  if (!maybeAfter) {
    const manifestPath = resolve(targetOrBefore);
    const baseDir = dirname(manifestPath);
    const raw = readJson(manifestPath);
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.changes) ? raw.changes : [];
    const target = (!Array.isArray(raw) && raw.target) || '';
    const changes = list.map((c, idx) => {
      const rule = c.rule ? Number(c.rule) : null;
      return {
        id: String(c.id || `c${idx + 1}`),
        rule,
        title: String(c.title || (rule ? rules[rule] : `Change ${idx + 1}`)),
        file: String(c.file || (Array.isArray(c.files) ? c.files[0] : '') || ''),
        views: pairViews(loadShots(c.before, baseDir), loadShots(c.after, baseDir)),
      };
    });
    return { target, changes, outDir: baseDir };
  }
  const bDir = resolve(targetOrBefore), aDir = resolve(maybeAfter);
  const bRep = readJson(join(bDir, 'report.json'), {});
  const aRep = readJson(join(aDir, 'report.json'), {});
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
    changes: [{ id: 'c1', rule, title, file: '', views }],
    outDir: aDir,
  };
}

function renderLegacyHtml(payload, liveServer) {
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Review UI changes</title>
<style>
  *,*::before,*::after{box-sizing:border-box;margin:0}
  :root{--bg:#f6f6f4;--surface:#fff;--subtle:#eeeeea;--border:#e2e2dd;--border-strong:#c6c6bf;--ink:#15171a;--muted:#5c6066;--accept-bg:#e7f4ec;--accept-ink:#165b33;--accept-border:#b6dfc5;--decline-bg:#fbeaea;--decline-ink:#8f1d1d;--decline-border:#efc0c0;--focus:#1b62d6}
  html{scrollbar-gutter:stable;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,sans-serif}
  button,textarea{font:inherit;color:inherit}button{cursor:pointer}:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
  .shell{max-width:1320px;margin:0 auto;padding:18px 20px 40px}
  .topbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding-bottom:14px;border-bottom:1px solid var(--border)}
  .head-left{display:flex;flex-wrap:wrap;align-items:baseline;gap:10px}
  .step-counter{font-size:13px;font-weight:700;color:var(--muted);font-variant-numeric:tabular-nums}
  .change-title{font-size:18px;font-weight:700}
  .actions{display:flex;flex-wrap:wrap;gap:6px}
  .btn{display:inline-flex;align-items:center;gap:6px;min-height:36px;padding:0 14px;border-radius:6px;border:1px solid var(--border-strong);background:var(--surface);font-weight:600}
  .btn:hover{background:var(--subtle)}.btn.primary{background:var(--ink);color:#fff;border-color:var(--ink)}
  .btn.accept[aria-pressed="true"]{background:var(--accept-bg);color:var(--accept-ink);border-color:var(--accept-border)}
  .btn.decline[aria-pressed="true"]{background:var(--decline-bg);color:var(--decline-ink);border-color:var(--decline-border)}
  .strip{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-top:12px}
  .pills{display:flex;flex-wrap:wrap;gap:4px}
  .pill{min-width:28px;height:28px;padding:0 8px;border-radius:6px;border:1px solid var(--border);background:var(--surface);font-size:12px;font-weight:600;color:var(--muted)}
  .pill.accepted{background:var(--accept-bg);color:var(--accept-ink);border-color:var(--accept-border)}
  .pill.declined{background:var(--decline-bg);color:var(--decline-ink);border-color:var(--decline-border)}
  .pill.current{border-color:var(--ink);color:var(--ink);box-shadow:inset 0 0 0 1px var(--ink)}
  .seg{display:inline-flex;background:var(--subtle);padding:3px;border-radius:9px;gap:2px}
  .seg button{border:0;background:transparent;min-height:28px;padding:0 10px;border-radius:6px;font-size:13px;font-weight:600;color:var(--muted)}
  .seg button[aria-pressed="true"]{background:var(--surface);color:var(--ink)}
  .viewer{margin-top:14px;background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:10px}
  .sbs{display:grid;grid-template-columns:1fr 1fr;gap:10px}@media(max-width:780px){.sbs{grid-template-columns:1fr}}
  .col-head{font-size:13px;font-weight:600;color:var(--muted);margin-bottom:6px}
  .frame{border:1px solid var(--border);border-radius:6px;overflow:hidden;background:var(--bg)}.frame img{display:block;width:100%;height:auto}
  .note-bar{margin-top:10px;display:none}.note-bar.open{display:block}.note-bar textarea{width:100%;min-height:60px;padding:8px 12px;border:1px solid var(--border-strong);border-radius:6px}
  .banner{margin-top:12px;padding:10px 14px;border-radius:6px;display:none}.banner.ok{display:block;background:var(--accept-bg);color:var(--accept-ink)}
</style>
</head>
<body>
<div class="shell">
  <header class="topbar"><div class="head-left"><span class="step-counter" id="counter"></span><h1 class="change-title" id="title"></h1></div><div class="actions" id="top-actions"></div></header>
  <div class="strip"><div class="pills" id="pills"></div><div id="view-controls"></div></div>
  <div class="note-bar" id="note-bar"><textarea id="note-input" placeholder="Note for this change"></textarea></div>
  <div class="banner" id="banner"></div>
  <main id="stage"></main>
</div>
<script>
const DATA=${safeJson}, LIVE=${liveServer ? 'true' : 'false'};
const state={idx:0,viewIdx:0,noteOpen:false,decisions:Object.fromEntries(DATA.changes.map(c=>[c.id,{status:'pending',note:''}]))};
const esc=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const buildResult=()=>{const items=DATA.changes.map(c=>({id:c.id,rule:c.rule,title:c.title,file:c.file,status:state.decisions[c.id].status,note:state.decisions[c.id].note.trim()}));return{target:DATA.target,reviewedAt:new Date().toISOString(),summary:{accepted:items.filter(i=>i.status==='accepted').length,declined:items.filter(i=>i.status==='declined').length,pending:items.filter(i=>i.status==='pending').length,withNotes:items.filter(i=>i.note).length},items,generalNote:''}};
async function submit(btn){const r=await fetch('/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(buildResult())});if(r.ok){document.getElementById('banner').className='banner ok';document.getElementById('banner').textContent='Saved review-decisions.json.';btn.disabled=true}}
function decide(st){const c=DATA.changes[state.idx];if(!c)return;const d=state.decisions[c.id];d.status=d.status===st?'pending':st;if(d.status!=='pending'&&state.idx+1<DATA.changes.length)state.idx++;render()}
function render(){
  document.getElementById('pills').innerHTML=DATA.changes.map((c,i)=>'<button class="pill '+(state.decisions[c.id].status!=='pending'?state.decisions[c.id].status:'')+' '+(i===state.idx?'current':'')+'" data-i="'+i+'">'+(i+1)+'</button>').join('');
  document.querySelectorAll('.pill').forEach(b=>b.onclick=()=>{state.idx=+b.dataset.i;render()});
  const c=DATA.changes[state.idx],d=state.decisions[c.id];
  document.getElementById('counter').textContent=(state.idx+1)+' / '+DATA.changes.length;
  document.getElementById('title').textContent=c.title;
  document.getElementById('top-actions').innerHTML='<button class="btn accept" id="a" aria-pressed="'+(d.status==='accepted')+'">Accept</button><button class="btn decline" id="d" aria-pressed="'+(d.status==='declined')+'">Decline</button><button class="btn" id="n">Note</button>'+(LIVE?'<button class="btn primary" id="f">Finish review</button>':'');
  document.getElementById('a').onclick=()=>decide('accepted');document.getElementById('d').onclick=()=>decide('declined');
  document.getElementById('n').onclick=()=>{state.noteOpen=!state.noteOpen;render()};
  const f=document.getElementById('f');if(f)f.onclick=()=>submit(f);
  const nb=document.getElementById('note-bar'),ni=document.getElementById('note-input');
  nb.className='note-bar'+(state.noteOpen||d.note?' open':'');ni.value=d.note;ni.oninput=()=>{d.note=ni.value};
  document.getElementById('view-controls').innerHTML=c.views.length>1?'<div class="seg">'+c.views.map((v,i)=>'<button data-v="'+i+'" aria-pressed="'+(i===state.viewIdx)+'">'+esc(v.label)+'</button>').join('')+'</div>':'';
  document.querySelectorAll('[data-v]').forEach(b=>b.onclick=()=>{state.viewIdx=+b.dataset.v;render()});
  const v=c.views[state.viewIdx]||c.views[0];
  document.getElementById('stage').innerHTML='<div class="viewer"><div class="sbs"><div><div class="col-head">Before</div><div class="frame">'+(v?.before||[]).map(s=>'<img src="'+s+'">').join('')+'</div></div><div><div class="col-head">After</div><div class="frame">'+(v?.after||[]).map(s=>'<img src="'+s+'">').join('')+'</div></div></div></div>';
}
render();
</script>
</body>
</html>`;
}

export async function review(firstArg, secondArg, opt = {}, rules = {}, helpers = {}) {
  // Auto-detect live session directory or session.json!
  if (!secondArg && firstArg) {
    const abs = resolve(firstArg);
    const sessionDir = existsSync(join(abs, 'session.json')) ? abs
      : (abs.endsWith('session.json') && existsSync(abs)) ? dirname(abs) : null;
    if (sessionDir) {
      return serveLiveReview(sessionDir, opt, helpers);
    }
  }

  // Legacy screenshot deck fallback (review.json or <before-dir> <after-dir>)
  const { target, changes, outDir } = loadLegacyManifest(firstArg, secondArg, opt, rules);
  const payload = { target, generatedAt: new Date().toISOString(), changes };
  const htmlFile = resolve(opt.out || join(outDir, 'review.html'));
  const decisionsFile = join(outDir, 'review-decisions.json');
  mkdirSync(dirname(htmlFile), { recursive: true });
  writeFileSync(htmlFile, renderLegacyHtml(payload, false));
  if (opt.static) return { htmlFile, decisionsFile, staticOnly: true };

  const liveHtml = renderLegacyHtml(payload, true);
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
            }, 200);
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
      if (!opt['no-open']) openUrl(url);
    });
  });
}
