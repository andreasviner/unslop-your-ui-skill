// Manages live-updating review sessions: baseline snapshotting, automatic step patch recording,
// 3-way patch replay, live HTML snapshot materialization (PC + Phone), and disk apply/revert.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import {
  applyFilesToDisk,
  formatStepSourceDiff,
  normalizeRelPath,
  replaySteps,
  scanWorkspaceFiles,
  sha256,
} from './patches.mjs';
import {
  captureStateSnapshots,
  computeSnapshotDiff,
  formatDiffForModel,
  inlineAssetsIntoHtml,
} from './snapshot.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.otf': 'font/otf',
};

const MAX_SNAPSHOT_BYTES = 1_500_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJson(file, fallback = null) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

function isLikelyText(buf) {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) if (buf[i] === 0) return false;
  return true;
}

export function stateKey(stepIds) {
  const clean = stepIds.map(String).filter(Boolean);
  return clean.length ? clean.join('-') : 'base';
}

export function parseViewports(spec = '1440x900,390x844') {
  const views = String(spec).split(',').map((v) => v.trim().split('x').map(Number));
  if (!views.length || views.some(([w, h]) => !(w > 0 && h > 0))) {
    throw new Error('--viewport looks like 1440x900,390x844');
  }
  return views;
}

// ---------- Git-aware lightweight workspace tracker ----------
function gitCmd(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 20_000_000 });
  } catch {
    return null;
  }
}

function getGitInfo(projectRoot) {
  const top = gitCmd(projectRoot, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  // If projectRoot itself is inside a gitignored directory (e.g. .tmp/demo), treat as non-git so files are still tracked.
  if (gitCmd(projectRoot, ['check-ignore', '.']) !== null) return null;
  const head = gitCmd(projectRoot, ['rev-parse', 'HEAD'])?.trim() || null;
  return { top: resolve(top.trim()), head };
}

function saveBlob(blobsDir, text) {
  const hash = sha256(Buffer.from(text, 'utf8'));
  const file = join(blobsDir, hash);
  if (!existsSync(file)) {
    mkdirSync(blobsDir, { recursive: true });
    writeFileSync(file, text, 'utf8');
  }
  return hash;
}

function readTrackedContent(entry, blobsDir, projectRoot) {
  if (!entry) return null;
  if (entry.source === 'blob') {
    const p = join(blobsDir, entry.blob);
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  }
  if (entry.source === 'git' && entry.gitPath && entry.rev) {
    return gitCmd(projectRoot, ['show', `${entry.rev}:${entry.gitPath}`]);
  }
  return null;
}

function listWorkspacePaths(projectRoot, gitInfo, onlyFiles) {
  if (Array.isArray(onlyFiles) && onlyFiles.length) {
    return onlyFiles
      .map((f) => normalizeRelPath(projectRoot, resolve(projectRoot, f)))
      .filter((rel) => !rel.startsWith('..') && existsSync(resolve(projectRoot, rel)));
  }
  if (gitInfo) {
    const out = gitCmd(projectRoot, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    if (out !== null) {
      return out.split('\0').filter(Boolean).filter((rel) => !rel.startsWith('.unslop/') && rel !== '.unslop');
    }
  }
  return [...scanWorkspaceFiles(projectRoot).keys()];
}

function buildInitialTracker(projectRoot, blobsDir, onlyFiles = null) {
  const gitInfo = getGitInfo(projectRoot);
  const paths = listWorkspacePaths(projectRoot, gitInfo, onlyFiles);

  // Identify dirty/untracked files if git is available, so clean git files don't need copying
  const dirty = new Set();
  if (gitInfo && gitInfo.head) {
    const st = gitCmd(projectRoot, ['status', '--porcelain=v1', '-z', '-uall']);
    if (st !== null) {
      for (const rec of st.split('\0')) {
        if (!rec || rec.length < 4) continue;
        const p = rec.slice(3);
        const abs = resolve(gitInfo.top, p);
        const rel = normalizeRelPath(projectRoot, abs);
        if (!rel.startsWith('..')) dirty.add(rel);
      }
    }
  }

  const tracker = {};
  for (const rel of paths) {
    const abs = resolve(projectRoot, rel);
    let st;
    try { st = statSync(abs); } catch { continue; }
    if (!st.isFile() || st.size > MAX_SNAPSHOT_BYTES) continue;
    let buf;
    try { buf = readFileSync(abs); } catch { continue; }
    if (!isLikelyText(buf)) continue;

    const hash = sha256(buf);
    if (gitInfo && gitInfo.head && !dirty.has(rel)) {
      const gitPath = normalizeRelPath(gitInfo.top, abs);
      tracker[rel] = { hash, size: st.size, mtimeMs: st.mtimeMs, source: 'git', rev: gitInfo.head, gitPath };
    } else {
      const text = buf.toString('utf8');
      const blob = saveBlob(blobsDir, text);
      tracker[rel] = { hash, size: st.size, mtimeMs: st.mtimeMs, source: 'blob', blob };
    }
  }
  return tracker;
}

function detectChangedFiles(projectRoot, tracker, blobsDir, onlyFiles = null) {
  const gitInfo = getGitInfo(projectRoot);
  const currentPaths = new Set(listWorkspacePaths(projectRoot, gitInfo, onlyFiles));
  const trackedPaths = onlyFiles?.length
    ? new Set(onlyFiles.map((f) => normalizeRelPath(projectRoot, resolve(projectRoot, f))))
    : new Set(Object.keys(tracker));

  const allPaths = new Set([...trackedPaths, ...currentPaths]);
  const changes = {};
  const nextTracker = { ...tracker };

  for (const rel of allPaths) {
    const abs = resolve(projectRoot, rel);
    const prevEntry = tracker[rel];
    const exists = existsSync(abs);

    if (!exists) {
      if (prevEntry) {
        const pre = readTrackedContent(prevEntry, blobsDir, projectRoot);
        if (pre !== null) {
          changes[rel] = { pre, post: null };
          delete nextTracker[rel];
        }
      }
      continue;
    }

    let st;
    try { st = statSync(abs); } catch { continue; }
    if (!st.isFile() || st.size > MAX_SNAPSHOT_BYTES) continue;

    // Fast skip only if size/mtime match and file was not touched within the last 2s (avoids coarse mtime races)
    if (prevEntry && prevEntry.size === st.size && prevEntry.mtimeMs === st.mtimeMs && Math.abs(Date.now() - st.mtimeMs) > 2000) continue;

    let buf;
    try { buf = readFileSync(abs); } catch { continue; }
    if (!isLikelyText(buf)) continue;

    const hash = sha256(buf);
    if (prevEntry && prevEntry.hash === hash) {
      nextTracker[rel] = { ...prevEntry, size: st.size, mtimeMs: st.mtimeMs };
      continue;
    }

    const post = buf.toString('utf8');
    const pre = prevEntry ? readTrackedContent(prevEntry, blobsDir, projectRoot) : null;
    if (pre === post) continue;

    const blob = saveBlob(blobsDir, post);
    changes[rel] = { pre, post };
    nextTracker[rel] = { hash, size: st.size, mtimeMs: st.mtimeMs, source: 'blob', blob };
  }

  return { changes, nextTracker };
}

// ---------- Virtual overlay HTTP server (serves patched local files with zero disk writes!) ----------
export async function serveOverlay(projectRoot, overrides = {}) {
  projectRoot = resolve(projectRoot);
  const normalized = new Map();
  for (const [k, v] of Object.entries(overrides)) {
    normalized.set(k.replace(/^\.?\//, '').split(sep).join('/'), v);
  }

  const server = createServer((req, res) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
    let rel = pathname.replace(/^\/+/, '');
    let abs = resolve(projectRoot, rel);
    if (abs !== projectRoot && !abs.startsWith(projectRoot + sep)) { res.writeHead(403).end(); return; }

    if (existsSync(abs) && statSync(abs).isDirectory()) {
      rel = rel ? `${rel.replace(/\/$/, '')}/index.html` : 'index.html';
      abs = resolve(projectRoot, rel);
    }

    const mime = TYPES[extname(rel).toLowerCase()] || 'application/octet-stream';
    if (normalized.has(rel)) {
      const content = normalized.get(rel);
      if (content === null) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' }).end(content);
      return;
    }

    if (!existsSync(abs) || !statSync(abs).isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' }).end(readFileSync(abs));
  });

  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

// ---------- State disk cache ----------
export function saveRenderedState(sessionDir, key, stepIds, views) {
  const dir = join(sessionDir, 'states', key);
  mkdirSync(dir, { recursive: true });
  const metaViews = {};
  for (const [vp, snap] of Object.entries(views)) {
    const htmlFile = `${vp}.html`;
    writeFileSync(join(dir, htmlFile), snap.html, 'utf8');
    const { html: _omit, ...rest } = snap;
    metaViews[vp] = { ...rest, htmlFile };
  }
  writeJson(join(dir, 'meta.json'), {
    key,
    stepIds: stepIds.map(String),
    capturedAt: new Date().toISOString(),
    views: metaViews,
  });
}

export function loadRenderedState(sessionDir, key, { includeHtml = false } = {}) {
  const dir = join(sessionDir, 'states', key);
  const meta = readJson(join(dir, 'meta.json'));
  if (!meta) return null;
  const views = {};
  for (const [vp, v] of Object.entries(meta.views || {})) {
    const htmlPath = join(dir, v.htmlFile || `${vp}.html`);
    views[vp] = includeHtml && existsSync(htmlPath)
      ? { ...v, html: readFileSync(htmlPath, 'utf8') }
      : { ...v };
  }
  return { ...meta, views };
}

export function readStateFrameHtml(sessionDir, key, viewport) {
  const file = join(sessionDir, 'states', key, `${viewport}.html`);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

// ---------- Public Session Commands ----------
export async function initSession(target, opt = {}, { openBrowser }) {
  const sessionDir = resolve(opt.out || opt.dir || join('.unslop', 'review'));
  const viewports = parseViewports(opt.viewport || '1440x900,390x844');
  const onlyFiles = opt.files ? String(opt.files).split(',').map((s) => s.trim()).filter(Boolean) : null;

  let targetType = 'url';
  let targetUrl = target;
  let targetFile = '';
  let targetQuery = '';
  let projectRoot;

  if (!/^https?:/i.test(target)) {
    targetType = 'file';
    let file = resolve(target);
    if (!existsSync(file)) {
      const cut = target.search(/[?#]/);
      if (cut > 0) {
        targetQuery = target.slice(cut);
        file = resolve(target.slice(0, cut));
      }
    }
    if (!existsSync(file)) {
      throw new Error(`No such file or folder: ${target}. For a running app, pass its full URL (http://localhost:3000).`);
    }
    projectRoot = resolve(opt.root || (statSync(file).isDirectory() ? file : dirname(file)));
    targetFile = statSync(file).isDirectory()
      ? normalizeRelPath(projectRoot, join(file, 'index.html'))
      : normalizeRelPath(projectRoot, file);
    targetUrl = '';
  } else {
    projectRoot = resolve(opt.root || process.cwd());
  }

  // Fresh session directory
  rmSync(sessionDir, { recursive: true, force: true });
  mkdirSync(join(sessionDir, 'assets'), { recursive: true });
  mkdirSync(join(sessionDir, 'states'), { recursive: true });
  mkdirSync(join(sessionDir, 'steps'), { recursive: true });
  mkdirSync(join(sessionDir, 'blobs'), { recursive: true });
  if (dirname(sessionDir).endsWith('.unslop')) {
    writeFileSync(join(dirname(sessionDir), '.gitignore'), '*\n');
  }

  const tracker = buildInitialTracker(projectRoot, join(sessionDir, 'blobs'), onlyFiles);
  writeJson(join(sessionDir, 'tracker.json'), tracker);
  writeJson(join(sessionDir, 'baseline.json'), {});
  writeJson(join(sessionDir, 'decisions.json'), { decisions: {}, generalNote: '' });

  const session = {
    version: 2,
    target,
    targetType,
    targetUrl,
    targetFile,
    targetQuery,
    projectRoot,
    viewports: viewports.map(([w, h]) => `${w}x${h}`),
    doSteps: opt.do || '',
    delay: opt.delay === undefined ? 0 : +opt.delay,
    onlyFiles,
    createdAt: new Date().toISOString(),
    steps: [],
  };

  let overlay;
  const browser = opt.browser || await openBrowser(opt.cdp);
  try {
    let captureUrl = targetUrl;
    if (targetType === 'file') {
      overlay = await serveOverlay(projectRoot);
      captureUrl = `${overlay.url}/${targetFile.replace(/^\/+/, '')}${targetQuery}`;
    }
    const views = await captureStateSnapshots(browser, captureUrl, {
      viewports,
      delay: session.delay,
      steps: session.doSteps,
      assetsDir: join(sessionDir, 'assets'),
      proxyOrigin: targetType === 'url',
    });
    saveRenderedState(sessionDir, 'base', [], views);
    writeJson(join(sessionDir, 'session.json'), session);
    return { sessionDir, session, views };
  } finally {
    if (!opt.browser) await browser.close();
    overlay?.close();
  }
}

export async function recordStep(sessionDir, opt = {}, { openBrowser, rules = {} }) {
  sessionDir = resolve(sessionDir || join('.unslop', 'review'));
  const sessionPath = join(sessionDir, 'session.json');
  const session = readJson(sessionPath);
  if (!session) throw new Error(`No review session found in ${sessionDir}. Run "unslop.mjs review init <url-or-file>" first.`);

  const tracker = readJson(join(sessionDir, 'tracker.json'), {});
  const baseline = readJson(join(sessionDir, 'baseline.json'), {});
  const blobsDir = join(sessionDir, 'blobs');
  const scopeFiles = opt.files
    ? String(opt.files).split(',').map((s) => s.trim()).filter(Boolean)
    : session.onlyFiles;

  const { changes, nextTracker } = detectChangedFiles(session.projectRoot, tracker, blobsDir, scopeFiles);
  const changedPaths = Object.keys(changes);
  if (!changedPaths.length) {
    throw new Error('No file changes detected since the last step. Edit a file first, then run "unslop.mjs review step".');
  }

  for (const [rel, { pre }] of Object.entries(changes)) {
    if (!(rel in baseline)) baseline[rel] = pre;
  }

  const nextNum = session.steps.length + 1;
  const id = String(opt.id || nextNum);
  const rule = opt.rule ? Number(opt.rule) : null;
  const title = String(opt.title || (rule && rules[rule] ? rules[rule] : `Change ${nextNum}`));
  const prevStepIds = session.steps.map((s) => s.id);
  const curStepIds = [...prevStepIds, id];
  const prevKey = stateKey(prevStepIds);
  const curKey = stateKey(curStepIds);
  const viewports = parseViewports(session.viewports.join(','));

  let overlay;
  const browser = opt.browser || await openBrowser(opt.cdp);
  try {
    let captureUrl = session.targetUrl;
    if (session.targetType === 'file') {
      overlay = await serveOverlay(session.projectRoot);
      captureUrl = `${overlay.url}/${session.targetFile.replace(/^\/+/, '')}${session.targetQuery}`;
    }
    const views = await captureStateSnapshots(browser, captureUrl, {
      viewports,
      delay: session.delay,
      steps: session.doSteps,
      assetsDir: join(sessionDir, 'assets'),
      proxyOrigin: session.targetType === 'url',
    });
    saveRenderedState(sessionDir, curKey, curStepIds, views);

    const prevState = loadRenderedState(sessionDir, prevKey);
    const viewDiffs = {};
    for (const vp of session.viewports) {
      viewDiffs[vp] = computeSnapshotDiff(prevState?.views?.[vp], views[vp]);
    }

    const sourceDiff = formatStepSourceDiff(changes);
    const stepFolder = join(sessionDir, 'steps', String(nextNum).padStart(2, '0'));
    mkdirSync(stepFolder, { recursive: true });
    writeJson(join(stepFolder, 'patch.json'), { id, rule, title, files: changes, sourceDiff });
    writeJson(join(stepFolder, 'diff.json'), viewDiffs);
    const diffMd = formatDiffForModel(viewDiffs, { title, rule, files: changedPaths, sourceDiff });
    writeFileSync(join(stepFolder, 'diff.md'), diffMd, 'utf8');

    const stepMeta = {
      id,
      index: nextNum,
      rule,
      title,
      files: changedPaths,
      folder: String(nextNum).padStart(2, '0'),
      recordedBeforeKey: prevKey,
      recordedAfterKey: curKey,
    };
    session.steps.push(stepMeta);

    writeJson(sessionPath, session);
    writeJson(join(sessionDir, 'baseline.json'), baseline);
    writeJson(join(sessionDir, 'tracker.json'), nextTracker);

    return { step: stepMeta, viewDiffs, diffMd, changedPaths };
  } finally {
    if (!opt.browser) await browser.close();
    overlay?.close();
  }
}

export function undoStep(sessionDir) {
  sessionDir = resolve(sessionDir || join('.unslop', 'review'));
  const sessionPath = join(sessionDir, 'session.json');
  const session = readJson(sessionPath);
  if (!session) throw new Error(`No review session found in ${sessionDir}.`);
  if (!session.steps.length) throw new Error('No recorded steps to undo.');

  const last = session.steps.pop();
  const patch = readJson(join(sessionDir, 'steps', last.folder, 'patch.json'));
  const restoreMap = {};
  for (const [rel, { pre }] of Object.entries(patch?.files || {})) {
    restoreMap[rel] = pre;
  }
  const restored = applyFilesToDisk(session.projectRoot, restoreMap);

  // Rebuild tracker entries for restored files
  const tracker = readJson(join(sessionDir, 'tracker.json'), {});
  const blobsDir = join(sessionDir, 'blobs');
  for (const [rel, content] of Object.entries(restoreMap)) {
    if (content === null) {
      delete tracker[rel];
    } else {
      const abs = resolve(session.projectRoot, rel);
      const st = statSync(abs);
      const blob = saveBlob(blobsDir, content);
      tracker[rel] = { hash: sha256(Buffer.from(content, 'utf8')), size: st.size, mtimeMs: st.mtimeMs, source: 'blob', blob };
    }
  }

  rmSync(join(sessionDir, 'steps', last.folder), { recursive: true, force: true });
  writeJson(sessionPath, session);
  writeJson(join(sessionDir, 'tracker.json'), tracker);
  return { undone: last, restored };
}

export function loadSessionFull(sessionDir) {
  sessionDir = resolve(sessionDir);
  const session = readJson(join(sessionDir, 'session.json'));
  if (!session) return null;
  const baseline = readJson(join(sessionDir, 'baseline.json'), {});
  const decisions = readJson(join(sessionDir, 'decisions.json'), { decisions: {}, generalNote: '' });
  const steps = session.steps.map((s) => {
    const patch = readJson(join(sessionDir, 'steps', s.folder, 'patch.json'), { files: {}, sourceDiff: '' });
    return { ...s, filesMap: patch.files || {}, sourceDiff: patch.sourceDiff || '' };
  });
  return { sessionDir, session, baseline, decisions, steps };
}

// ---------- Live Materializer (replays arbitrary accepted step subsets & captures live HTML) ----------
export function createMaterializer(sessionDir, { openBrowser, cdp } = {}) {
  const loaded = loadSessionFull(sessionDir);
  if (!loaded) throw new Error(`No review session in ${sessionDir}`);
  const { session, baseline, steps } = loaded;
  const viewports = parseViewports(session.viewports.join(','));
  const allStepsForReplay = steps.map((s) => ({ id: s.id, title: s.title, files: s.filesMap }));

  // Capture exact pre-serve state of touched files on disk so we can safely restore on cancel
  const preServeFiles = {};
  for (const rel of Object.keys(baseline)) {
    const abs = resolve(session.projectRoot, rel);
    preServeFiles[rel] = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
  }

  let browserPromise = null;
  let queue = Promise.resolve();
  let lastDiskContentHash = null;
  let diskMutated = false;

  const getBrowser = () => {
    if (!browserPromise) browserPromise = openBrowser(cdp);
    return browserPromise;
  };

  const renderState = async (stepIds) => {
    const orderedIds = steps.filter((s) => stepIds.includes(String(s.id))).map((s) => String(s.id));
    const key = stateKey(orderedIds);

    const cached = loadRenderedState(sessionDir, key);
    if (cached && session.viewports.every((vp) => cached.views?.[vp])) {
      return { ok: true, key, stepIds: orderedIds, views: cached.views, conflicts: [], fromCache: true };
    }

    const replayed = replaySteps(baseline, allStepsForReplay, orderedIds);
    if (!replayed.ok) {
      return { ok: false, key, stepIds: orderedIds, views: null, conflicts: replayed.conflicts, fromCache: false };
    }

    const browser = await getBrowser();
    let views;

    if (session.targetType === 'file') {
      // Virtual overlay: zero mutations to user's workspace during live preview!
      const overlay = await serveOverlay(session.projectRoot, replayed.files);
      try {
        const captureUrl = `${overlay.url}/${session.targetFile.replace(/^\/+/, '')}${session.targetQuery}`;
        views = await captureStateSnapshots(browser, captureUrl, {
          viewports,
          delay: session.delay,
          steps: session.doSteps,
          assetsDir: join(sessionDir, 'assets'),
          proxyOrigin: false,
        });
      } finally {
        overlay.close();
      }
    } else {
      // Live dev server: apply minimal diff to projectRoot, wait for rebuild/HMR, capture fresh HTML
      const touched = applyFilesToDisk(session.projectRoot, replayed.files);
      if (touched.length) diskMutated = true;

      const primaryVp = session.viewports[0];
      const waits = touched.length ? [260, 450, 750] : [0];
      for (let attempt = 0; attempt < waits.length; attempt++) {
        if (waits[attempt]) await sleep(waits[attempt]);
        views = await captureStateSnapshots(browser, session.targetUrl, {
          viewports,
          delay: session.delay,
          steps: session.doSteps,
          assetsDir: join(sessionDir, 'assets'),
          proxyOrigin: true,
        });
        const curHash = views[primaryVp]?.contentHash;
        if (!touched.length || !lastDiskContentHash || curHash !== lastDiskContentHash) {
          lastDiskContentHash = curHash;
          break;
        }
      }
    }

    saveRenderedState(sessionDir, key, orderedIds, views);
    const saved = loadRenderedState(sessionDir, key);
    return { ok: true, key, stepIds: orderedIds, views: saved.views, conflicts: [], fromCache: false };
  };

  return {
    session,
    baseline,
    steps,
    ensureState(stepIds) {
      const task = queue.then(() => renderState(stepIds));
      queue = task.catch(() => {});
      return task;
    },
    applyAccepted(acceptedIds) {
      const orderedIds = steps.filter((s) => acceptedIds.includes(String(s.id))).map((s) => String(s.id));
      const replayed = replaySteps(baseline, allStepsForReplay, orderedIds);
      if (!replayed.ok) return { ok: false, conflicts: replayed.conflicts, touched: [] };
      const touched = applyFilesToDisk(session.projectRoot, replayed.files);
      diskMutated = false; // Final state intentionally applied
      return { ok: true, conflicts: [], touched, appliedStepIds: orderedIds };
    },
    restoreIfUnfinished() {
      if (!diskMutated) return [];
      const touched = applyFilesToDisk(session.projectRoot, preServeFiles);
      diskMutated = false;
      return touched;
    },
    exportStaticBundle() {
      // Inline all recorded states into a self-contained static fallback bundle
      const assetsDir = join(sessionDir, 'assets');
      const states = {};
      const keys = new Set(['base', ...steps.flatMap((s) => [s.recordedBeforeKey, s.recordedAfterKey])]);
      for (const k of keys) {
        const st = loadRenderedState(sessionDir, k, { includeHtml: true });
        if (!st) continue;
        states[k] = {};
        for (const [vp, v] of Object.entries(st.views)) {
          states[k][vp] = {
            ...v,
            html: inlineAssetsIntoHtml(v.html || '', assetsDir),
          };
        }
      }
      return states;
    },
    async close() {
      if (browserPromise) {
        const b = await browserPromise.catch(() => null);
        browserPromise = null;
        await b?.close().catch(() => {});
      }
    },
  };
}
