// Builds a self-contained before/after review page where you can Accept, Reject, or add Notes per change.
// Optional local server saves review-decisions.json and prints a Markdown summary for the agent.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function imgDataUri(dir, file) {
  const full = join(dir, file);
  if (!existsSync(full)) return null;
  const ext = file.toLowerCase().endsWith('.jpg') || file.toLowerCase().endsWith('.jpeg') ? 'jpeg' : 'png';
  return `data:image/${ext};base64,${readFileSync(full).toString('base64')}`;
}

function buildItems(beforeReport, afterReport, changesPath, rules) {
  const items = [];
  const coveredRules = new Set();

  if (changesPath) {
    const raw = readJson(resolve(changesPath));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.changes) ? raw.changes : [];
    for (const [idx, c] of list.entries()) {
      const rule = c.rule ? Number(c.rule) : null;
      if (rule) coveredRules.add(rule);
      items.push({
        id: String(c.id || `change-${idx + 1}`),
        rule,
        ruleName: rule ? (rules[rule] || `Rule #${rule}`) : '',
        title: String(c.title || (rule ? rules[rule] : `Change ${idx + 1}`)),
        summary: String(c.summary || ''),
        files: Array.isArray(c.files) ? c.files.map(String) : c.file ? [String(c.file)] : [],
        deleted: Array.isArray(c.deleted) ? c.deleted.map(String) : [],
      });
    }
  }

  // Also include any scanner-measured rule diffs not already covered in --changes.
  const bFirst = beforeReport.views?.[0];
  const aFirst = afterReport.views?.[0];
  if (bFirst && aFirst) {
    for (const [numStr, ruleName] of Object.entries(rules)) {
      const num = Number(numStr);
      if (coveredRules.has(num)) continue;
      const bHits = (bFirst.findings || []).filter((f) => f.rule === num);
      const aHits = (aFirst.findings || []).filter((f) => f.rule === num);
      if (!bHits.length && !aHits.length) continue;
      if (bHits.length === aHits.length && bHits.every((f, i) => f.message === aHits[i]?.message)) continue;
      const sample = bHits[0]?.message || aHits[0]?.message || '';
      items.push({
        id: `rule-${num}`,
        rule: num,
        ruleName,
        title: ruleName,
        summary: `${bHits.length} before -> ${aHits.length} after${sample ? `. ${sample}` : ''}`,
        files: [],
        deleted: [],
      });
    }
  }

  if (!items.length) {
    items.push({
      id: 'overall',
      rule: null,
      ruleName: '',
      title: 'Overall visual changes',
      summary: 'Compare the before and after screenshots across viewports.',
      files: [],
      deleted: [],
    });
  }
  return items;
}

function buildPayload(beforeDir, afterDir, beforeReport, afterReport, items) {
  const views = (afterReport.views || []).map((a) => {
    const b = (beforeReport.views || []).find((x) => x.viewport === a.viewport);
    const w = Number(String(a.viewport).split('x')[0]) || 0;
    const label = w && w < 700 ? `Mobile (${a.viewport})` : `Desktop (${a.viewport})`;
    const countFindings = (v) => (v?.findings || []).filter((f) => f.confidence === 'high').length;
    return {
      viewport: a.viewport,
      label,
      beforeClean: (b?.files?.clean || []).map((f) => imgDataUri(beforeDir, f)).filter(Boolean),
      afterClean: (a.files?.clean || []).map((f) => imgDataUri(afterDir, f)).filter(Boolean),
      beforeLoad: (b?.files?.load || []).map((f) => imgDataUri(beforeDir, f)).filter(Boolean),
      afterLoad: (a.files?.load || []).map((f) => imgDataUri(afterDir, f)).filter(Boolean),
      metrics: {
        words: [b?.metrics?.words ?? null, a.metrics?.words ?? null],
        controls: [b?.metrics?.controls ?? null, a.metrics?.controls ?? null],
        fontSizes: [b?.metrics?.fontSizes ?? null, a.metrics?.fontSizes ?? null],
        layoutShift: [b?.metrics?.layoutShift ?? null, a.metrics?.layoutShift ?? null],
        measuredFindings: [b ? countFindings(b) : null, countFindings(a)],
      },
    };
  });
  return {
    target: afterReport.target || beforeReport.target || '',
    steps: afterReport.steps || '',
    generatedAt: new Date().toISOString(),
    views,
    items,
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
    --subtle: #efefec;
    --border: #e2e2dd;
    --border-strong: #c8c8c1;
    --ink: #15171a;
    --muted: #5c6066;
    --accept-bg: #e7f4ec;
    --accept-ink: #165b33;
    --accept-border: #b6dfc5;
    --reject-bg: #fbeaea;
    --reject-ink: #8f1d1d;
    --reject-border: #efc0c0;
    --focus: #1b62d6;
    --card-r: 18px;
    --inner-r: 6px;
  }
  html { scrollbar-gutter: stable; background: var(--bg); color: var(--ink); font: 14px/1.5 system-ui, -apple-system, sans-serif; }
  body { min-height: 100vh; }
  button, textarea { font: inherit; color: inherit; }
  button { cursor: pointer; }
  :focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }

  .shell { max-width: 1280px; margin: 0 auto; padding: 24px 24px 48px; }
  .topbar {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 16px; padding-bottom: 20px; border-bottom: 1px solid var(--border);
  }
  .title-wrap h1 { font-size: 20px; font-weight: 700; line-height: 1.25; }
  .title-wrap p { font-size: 13px; color: var(--muted); margin-top: 2px; word-break: break-all; }
  .top-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }

  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    min-height: 36px; padding: 0 14px; border-radius: var(--inner-r);
    border: 1px solid var(--border-strong); background: var(--surface);
    font-size: 14px; font-weight: 600; white-space: nowrap;
    transition: background-color 120ms ease, border-color 120ms ease;
  }
  .btn:hover { background: var(--subtle); }
  .btn:disabled { opacity: 0.55; cursor: default; }
  .btn.primary { background: var(--ink); color: #fff; border-color: var(--ink); }
  .btn.primary:hover { background: #2c2f34; border-color: #2c2f34; }
  .btn[aria-pressed="true"].accept-btn { background: var(--accept-bg); color: var(--accept-ink); border-color: var(--accept-border); }
  .btn[aria-pressed="true"].reject-btn { background: var(--reject-bg); color: var(--reject-ink); border-color: var(--reject-border); }
  .btn[aria-pressed="true"].note-btn { background: var(--subtle); border-color: var(--ink); }

  .status-banner {
    margin-top: 16px; padding: 12px 16px; border-radius: var(--inner-r);
    font-size: 14px; display: none;
  }
  .status-banner.ok { display: block; background: var(--accept-bg); color: var(--accept-ink); border: 1px solid var(--accept-border); }
  .status-banner.err { display: block; background: var(--reject-bg); color: var(--reject-ink); border: 1px solid var(--reject-border); }

  .controls-bar {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 12px; margin-top: 20px;
  }
  .seg { display: inline-flex; background: var(--subtle); padding: 3px; border-radius: 10px; gap: 2px; }
  .seg button {
    border: 0; background: transparent; min-height: 30px; padding: 0 12px;
    border-radius: 7px; font-size: 13px; font-weight: 600; color: var(--muted);
  }
  .seg button[aria-pressed="true"] { background: var(--surface); color: var(--ink); box-shadow: 0 1px 2px rgba(0,0,0,0.08); }

  .metrics {
    display: flex; flex-wrap: wrap; gap: 20px; margin-top: 16px; padding: 12px 0;
    border-top: 1px solid var(--border); border-bottom: 1px solid var(--border);
    font-variant-numeric: tabular-nums;
  }
  .metric { display: flex; align-items: baseline; gap: 8px; }
  .metric .k { font-size: 13px; color: var(--muted); }
  .metric .v { font-size: 14px; font-weight: 600; }

  .workspace { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(320px, 1fr); gap: 24px; margin-top: 20px; align-items: start; }
  @media (max-width: 980px) { .workspace { grid-template-columns: 1fr; } }

  .viewer {
    background: var(--surface); border: 1px solid var(--border);
    border-radius: var(--card-r); padding: 12px;
  }
  .sbs-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: start; }
  @media (max-width: 720px) { .sbs-grid { grid-template-columns: 1fr; } }
  .shot-col h2 { font-size: 13px; font-weight: 600; color: var(--muted); margin-bottom: 8px; }
  .shot-frame {
    border: 1px solid var(--border); border-radius: var(--inner-r); overflow: hidden;
    background: var(--bg);
  }
  .shot-stack { display: flex; flex-direction: column; }
  .shot-stack img { display: block; width: 100%; height: auto; }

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
  .slider-range {
    position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: ew-resize;
  }
  .load-stack { display: grid; gap: 16px; }
  .empty-note { padding: 24px; text-align: center; color: var(--muted); font-size: 13px; }

  .panel {
    background: var(--surface); border: 1px solid var(--border);
    border-radius: var(--card-r); padding: 16px;
  }
  .panel-head {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--border);
  }
  .panel-head h2 { font-size: 14px; font-weight: 700; }
  .counts { font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .item-list { list-style: none; padding: 0; }
  .item {
    padding: 14px 8px; margin: 0 -8px; border-bottom: 1px solid var(--border);
    border-radius: var(--inner-r); transition: background-color 120ms ease;
  }
  .item:hover { background: var(--bg); }
  .item:last-child { border-bottom: 0; }
  .item-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
  .item-title { font-size: 14px; font-weight: 600; }
  .rule-tag { font-size: 13px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .item-desc { font-size: 13px; color: var(--muted); margin-top: 4px; }
  .item-meta { font-size: 13px; color: var(--muted); margin-top: 4px; word-break: break-word; }
  .item-meta code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--ink); }
  .item-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .item-actions .btn { min-height: 32px; padding: 0 11px; font-size: 13px; }

  .note-box { margin-top: 10px; display: none; }
  .note-box.open { display: block; }
  .note-box label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 4px; }
  .note-box textarea, .general-note textarea {
    width: 100%; min-height: 68px; padding: 8px 10px; resize: vertical;
    border: 1px solid var(--border-strong); border-radius: var(--inner-r);
    background: var(--surface); font-size: 14px; line-height: 1.45;
  }
  .general-note { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--border); }
  .general-note label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 6px; }
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="title-wrap">
      <h1>Review UI changes</h1>
      <p id="target-label"></p>
    </div>
    <div class="top-actions">
      <button type="button" class="btn" id="accept-rest">Accept remaining</button>
      <button type="button" class="btn" id="download-btn">Download JSON</button>
      <button type="button" class="btn${liveServer ? '' : ' primary'}" id="copy-btn">Copy feedback</button>${liveServer ? '\n      <button type="button" class="btn primary" id="finish-btn">Finish review</button>' : ''}
    </div>
  </header>

  <div id="status-banner" class="status-banner" role="alert"></div>

  <div class="controls-bar">
    <div class="seg" id="viewport-tabs" role="group" aria-label="Viewport"></div>
    <div class="seg" id="mode-tabs" role="group" aria-label="Comparison view">
      <button type="button" data-mode="sbs" aria-pressed="true">Side by side</button>
      <button type="button" data-mode="slider" aria-pressed="false">Slider</button>
      <button type="button" data-mode="load" aria-pressed="false">Load strip</button>
    </div>
  </div>

  <div class="metrics" id="metrics-bar"></div>

  <main class="workspace">
    <section class="viewer" id="viewer" aria-label="Before and after screenshots"></section>

    <aside class="panel" aria-label="Changes to review">
      <div class="panel-head">
        <h2>Changes</h2>
        <span class="counts" id="counts"></span>
      </div>
      <ul class="item-list" id="item-list"></ul>
      <div class="general-note">
        <label for="general-note">Overall notes</label>
        <textarea id="general-note" placeholder="Any extra instructions for the next pass"></textarea>
      </div>
    </aside>
  </main>
</div>

<script>
const DATA = ${safeJson};
const STORAGE_KEY = 'unslop-review:' + DATA.target + ':' + DATA.items.map((x) => x.id).join(',');

const state = {
  viewIdx: 0,
  mode: 'sbs',
  sliderPos: 50,
  decisions: Object.fromEntries(DATA.items.map((item) => [item.id, { status: 'pending', note: '', noteOpen: false }])),
  generalNote: '',
};

try {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  if (saved) {
    for (const item of DATA.items) {
      if (saved.decisions?.[item.id]) {
        state.decisions[item.id] = {
          status: saved.decisions[item.id].status || 'pending',
          note: saved.decisions[item.id].note || '',
          noteOpen: Boolean(saved.decisions[item.id].note),
        };
      }
    }
    state.generalNote = saved.generalNote || '';
  }
} catch {}

const persist = () => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ decisions: state.decisions, generalNote: state.generalNote })); } catch {}
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function setBanner(kind, message) {
  const el = document.getElementById('status-banner');
  el.className = 'status-banner ' + kind;
  el.textContent = message;
}

function buildResult() {
  const items = DATA.items.map((item) => {
    const d = state.decisions[item.id];
    return {
      id: item.id,
      rule: item.rule,
      title: item.title,
      files: item.files,
      status: d.status,
      note: d.note.trim(),
    };
  });
  const summary = {
    accepted: items.filter((i) => i.status === 'accepted').length,
    rejected: items.filter((i) => i.status === 'rejected').length,
    pending: items.filter((i) => i.status === 'pending').length,
    withNotes: items.filter((i) => i.note).length,
  };
  return {
    target: DATA.target,
    reviewedAt: new Date().toISOString(),
    summary,
    items,
    generalNote: state.generalNote.trim(),
  };
}

function formatMarkdown(res) {
  const lines = ['# UI Review Decisions', '', 'Target: ' + (res.target || 'current page')];
  const groups = [
    ['Rejected (revert these)', res.items.filter((i) => i.status === 'rejected')],
    ['Accepted with notes (keep and adjust)', res.items.filter((i) => i.status === 'accepted' && i.note)],
    ['Pending with notes', res.items.filter((i) => i.status === 'pending' && i.note)],
    ['Accepted', res.items.filter((i) => i.status === 'accepted' && !i.note)],
    ['Not decided yet', res.items.filter((i) => i.status === 'pending' && !i.note)],
  ];
  for (const [heading, list] of groups) {
    if (!list.length) continue;
    lines.push('', '## ' + heading);
    for (const i of list) {
      const prefix = i.rule ? '#' + i.rule + ' ' : '';
      const files = i.files.length ? ' (' + i.files.join(', ') + ')' : '';
      lines.push('- ' + prefix + i.title + files + (i.note ? ': ' + i.note : ''));
    }
  }
  if (res.generalNote) lines.push('', '## Overall notes', res.generalNote);
  return lines.join('\\n') + '\\n';
}

function renderViewports() {
  const wrap = document.getElementById('viewport-tabs');
  wrap.innerHTML = DATA.views.map((v, i) =>
    '<button type="button" data-idx="' + i + '" aria-pressed="' + (i === state.viewIdx) + '">' + esc(v.label) + '</button>'
  ).join('');
  wrap.querySelectorAll('button').forEach((b) => {
    b.onclick = () => { state.viewIdx = Number(b.dataset.idx); renderViewports(); renderMetrics(); renderViewer(); };
  });
}

function renderMetrics() {
  const v = DATA.views[state.viewIdx];
  const bar = document.getElementById('metrics-bar');
  if (!v) { bar.innerHTML = ''; return; }
  const rows = [
    ['Measured findings', v.metrics.measuredFindings],
    ['Words', v.metrics.words],
    ['Controls', v.metrics.controls],
    ['Font sizes', v.metrics.fontSizes],
    ['Layout shift', v.metrics.layoutShift],
  ];
  bar.innerHTML = rows.map(([k, [a, b]]) =>
    '<div class="metric"><span class="k">' + esc(k) + '</span><span class="v">' + esc(a ?? '-') + ' -> ' + esc(b ?? '-') + '</span></div>'
  ).join('');
}

function imgStack(srcs, altPrefix) {
  if (!srcs.length) return '<div class="empty-note">No screenshot available</div>';
  return '<div class="shot-stack">' + srcs.map((src, i) => '<img src="' + src + '" alt="' + esc(altPrefix) + ' ' + (i + 1) + '">').join('') + '</div>';
}

function renderViewer() {
  const v = DATA.views[state.viewIdx];
  const el = document.getElementById('viewer');
  if (!v) { el.innerHTML = '<div class="empty-note">No views found in report.json.</div>'; return; }
  if (state.mode === 'sbs') {
    el.innerHTML =
      '<div class="sbs-grid">' +
        '<div class="shot-col"><h2>Before</h2><div class="shot-frame">' + imgStack(v.beforeClean, 'Before screenshot') + '</div></div>' +
        '<div class="shot-col"><h2>After</h2><div class="shot-frame">' + imgStack(v.afterClean, 'After screenshot') + '</div></div>' +
      '</div>';
  } else if (state.mode === 'slider') {
    el.innerHTML =
      '<div class="slider-wrap" id="slider-wrap" style="--pos:' + state.sliderPos + '%">' +
        '<div class="slider-before">' + imgStack(v.beforeClean, 'Before screenshot') + '</div>' +
        '<div class="slider-after">' + imgStack(v.afterClean, 'After screenshot') + '</div>' +
        '<span class="slider-tag left">After</span><span class="slider-tag right">Before</span>' +
        '<div class="slider-line"></div><div class="slider-knob" aria-hidden="true">||</div>' +
        '<input class="slider-range" type="range" min="0" max="100" value="' + state.sliderPos + '" aria-label="Reveal after screenshot">' +
      '</div>';
    const range = el.querySelector('.slider-range');
    const wrap = el.querySelector('#slider-wrap');
    range.oninput = () => { state.sliderPos = Number(range.value); wrap.style.setProperty('--pos', state.sliderPos + '%'); };
  } else {
    el.innerHTML =
      '<div class="load-stack">' +
        '<div class="shot-col"><h2>Before loading strip</h2><div class="shot-frame">' + imgStack(v.beforeLoad, 'Before load strip') + '</div></div>' +
        '<div class="shot-col"><h2>After loading strip</h2><div class="shot-frame">' + imgStack(v.afterLoad, 'After load strip') + '</div></div>' +
      '</div>';
  }
}

function renderCounts() {
  const s = buildResult().summary;
  const parts = [s.accepted + ' accepted', s.rejected + ' rejected'];
  if (s.withNotes) parts.push(s.withNotes + ' notes');
  if (s.pending) parts.push(s.pending + ' left');
  document.getElementById('counts').textContent = parts.join(', ');
}

function renderItems() {
  const list = document.getElementById('item-list');
  list.innerHTML = DATA.items.map((item) => {
    const d = state.decisions[item.id];
    const filesHtml = item.files.length ? '<p class="item-meta">Files: ' + item.files.map((f) => '<code>' + esc(f) + '</code>').join(', ') + '</p>' : '';
    const deletedHtml = item.deleted.length ? '<p class="item-meta">Deleted: ' + esc(item.deleted.join('; ')) + '</p>' : '';
    const noteLabel = d.note.trim() ? 'Note (1)' : 'Note';
    return (
      '<li class="item" data-id="' + esc(item.id) + '">' +
        '<div class="item-top">' +
          '<span class="item-title">' + esc(item.title) + '</span>' +
          (item.rule ? '<span class="rule-tag">#' + item.rule + '</span>' : '') +
        '</div>' +
        (item.summary ? '<p class="item-desc">' + esc(item.summary) + '</p>' : '') +
        filesHtml + deletedHtml +
        '<div class="item-actions">' +
          '<button type="button" class="btn accept-btn" data-act="accepted" aria-pressed="' + (d.status === 'accepted') + '">Accept</button>' +
          '<button type="button" class="btn reject-btn" data-act="rejected" aria-pressed="' + (d.status === 'rejected') + '">Reject</button>' +
          '<button type="button" class="btn note-btn" data-act="note" aria-pressed="' + (d.noteOpen || Boolean(d.note.trim())) + '">' + noteLabel + '</button>' +
        '</div>' +
        '<div class="note-box ' + (d.noteOpen || d.note.trim() ? 'open' : '') + '">' +
          '<label for="note-' + esc(item.id) + '">Note for this change</label>' +
          '<textarea id="note-' + esc(item.id) + '" placeholder="Describe what to keep, change, or revert">' + esc(d.note) + '</textarea>' +
        '</div>' +
      '</li>'
    );
  }).join('');

  list.querySelectorAll('.item').forEach((row) => {
    const id = row.dataset.id;
    const d = state.decisions[id];
    row.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.onclick = () => {
        const act = btn.dataset.act;
        if (act === 'note') {
          d.noteOpen = !d.noteOpen;
          renderItems();
          if (d.noteOpen) document.getElementById('note-' + id)?.focus();
          return;
        }
        d.status = d.status === act ? 'pending' : act;
        persist();
        renderItems();
        renderCounts();
      };
    });
    const ta = row.querySelector('textarea');
    ta.oninput = () => {
      d.note = ta.value;
      d.noteOpen = true;
      const nb = row.querySelector('.note-btn');
      nb.textContent = d.note.trim() ? 'Note (1)' : 'Note';
      nb.setAttribute('aria-pressed', 'true');
      persist();
      renderCounts();
    };
  });
}

document.getElementById('target-label').textContent = DATA.target || 'Local capture';
document.getElementById('general-note').value = state.generalNote;
document.getElementById('general-note').oninput = (e) => { state.generalNote = e.target.value; persist(); };

document.querySelectorAll('#mode-tabs button').forEach((b) => {
  b.onclick = () => {
    state.mode = b.dataset.mode;
    document.querySelectorAll('#mode-tabs button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderViewer();
  };
});

document.getElementById('accept-rest').onclick = () => {
  for (const d of Object.values(state.decisions)) if (d.status === 'pending') d.status = 'accepted';
  persist();
  renderItems();
  renderCounts();
};

document.getElementById('copy-btn').onclick = async () => {
  const md = formatMarkdown(buildResult());
  const btn = document.getElementById('copy-btn');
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
  btn.textContent = 'Copied';
  setTimeout(() => { btn.textContent = 'Copy feedback'; }, 1500);
};

document.getElementById('download-btn').onclick = () => {
  const blob = new Blob([JSON.stringify(buildResult(), null, 2) + '\\n'], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'review-decisions.json';
  a.click();
  URL.revokeObjectURL(a.href);
};

const finishBtn = document.getElementById('finish-btn');
if (finishBtn) finishBtn.onclick = async () => {
  const res = buildResult();
  try {
    const r = await fetch('/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(res) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    setBanner('ok', 'Review saved to review-decisions.json. You can close this tab and return to your agent.');
    finishBtn.disabled = true;
  } catch {
    setBanner('err', 'Could not reach the local review server. Use Copy feedback and paste it into your agent.');
  }
};

renderViewports();
renderMetrics();
renderViewer();
renderItems();
renderCounts();
</script>
</body>
</html>
`;
}

export function formatDecisionsMarkdown(res) {
  const lines = ['# UI Review Decisions', '', `Target: ${res.target || 'current page'}`];
  const groups = [
    ['Rejected (revert these)', res.items.filter((i) => i.status === 'rejected')],
    ['Accepted with notes (keep and adjust)', res.items.filter((i) => i.status === 'accepted' && i.note)],
    ['Pending with notes', res.items.filter((i) => i.status === 'pending' && i.note)],
    ['Accepted', res.items.filter((i) => i.status === 'accepted' && !i.note)],
    ['Not decided yet', res.items.filter((i) => i.status === 'pending' && !i.note)],
  ];
  for (const [heading, list] of groups) {
    if (!list.length) continue;
    lines.push('', `## ${heading}`);
    for (const i of list) {
      const prefix = i.rule ? `#${i.rule} ` : '';
      const files = i.files?.length ? ` (${i.files.join(', ')})` : '';
      lines.push(`- ${prefix}${i.title}${files}${i.note ? `: ${i.note}` : ''}`);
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

export async function review(beforeDir, afterDir, opt = {}, rules = {}) {
  const bDir = resolve(beforeDir), aDir = resolve(afterDir);
  const beforeReport = readJson(join(bDir, 'report.json'));
  const afterReport = readJson(join(aDir, 'report.json'));
  const items = buildItems(beforeReport, afterReport, opt.changes, rules);
  const payload = buildPayload(bDir, aDir, beforeReport, afterReport, items);

  const htmlFile = resolve(opt.out || join(aDir, 'review.html'));
  const decisionsFile = join(aDir, 'review-decisions.json');
  mkdirSync(dirname(htmlFile), { recursive: true });

  // Always write a standalone static copy so opening review.html later still works.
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
      console.log(`Review page ready: ${url}`);
      console.log(`Standalone HTML:   ${htmlFile}`);
      console.log('Click Accept, Reject, or Note on each change, then press Finish review...');
      if (!opt['no-open']) openUrl(url);
    });
  });
}
