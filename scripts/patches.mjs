// Pure-JS line diff, unified diff formatter, 3-way merge, and workspace file tracker.
// Zero external dependencies so live patch replay works in git and non-git projects alike.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const IGNORED_DIRS = new Set([
  '.git', 'node_modules', '.unslop', '.next', '.nuxt', '.svelte-kit', '.astro',
  '.turbo', '.cache', '.parcel-cache', '.vite', 'dist', 'build', 'out', 'coverage',
  '__pycache__', '.venv', 'venv', 'target', '.idea', '.vscode',
]);

const MAX_TRACKED_FILE_BYTES = 1_500_000;

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function isLikelyText(buf) {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return false;
  }
  return true;
}

export function normalizeRelPath(root, filePath) {
  return relative(resolve(root), resolve(filePath)).split(sep).join('/');
}

/**
 * Walk workspace text files (skipping build/vendor/git dirs) and return Map<relPath, { hash, size, mtimeMs }>.
 */
export function scanWorkspaceFiles(root, onlyFiles = null) {
  root = resolve(root);
  const out = new Map();

  if (Array.isArray(onlyFiles) && onlyFiles.length) {
    for (const raw of onlyFiles) {
      const abs = resolve(root, raw);
      const rel = normalizeRelPath(root, abs);
      if (rel.startsWith('..') || !existsSync(abs)) continue;
      const st = statSync(abs);
      if (!st.isFile() || st.size > MAX_TRACKED_FILE_BYTES) continue;
      const buf = readFileSync(abs);
      if (!isLikelyText(buf)) continue;
      out.set(rel, { hash: sha256(buf), size: st.size, mtimeMs: st.mtimeMs });
    }
    return out;
  }

  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        const abs = join(dir, entry.name);
        let st;
        try { st = statSync(abs); } catch { continue; }
        if (st.size > MAX_TRACKED_FILE_BYTES) continue;
        let buf;
        try { buf = readFileSync(abs); } catch { continue; }
        if (!isLikelyText(buf)) continue;
        const rel = normalizeRelPath(root, abs);
        out.set(rel, { hash: sha256(buf), size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  walk(root);
  return out;
}

/**
 * Split text into lines preserving newline presence via trailing flag,
 * so diffing and 3-way merge round-trip exact file endings.
 */
function splitLines(text) {
  if (text === '') return [];
  return text.match(/[^\n]*\n|[^\n]+/g) || [];
}

/**
 * Compute LCS-based edit operations between line arrays a and b.
 * Uses prefix/suffix trimming + Myers shortest edit script (O(ND)) so even large files stay fast.
 * Returns array of { op: 'eq' | 'del' | 'ins', aStart, aEnd, bStart, bEnd, lines }.
 */
export function diffLineArrays(a, b) {
  let start = 0;
  let aEnd = a.length;
  let bEnd = b.length;
  while (start < aEnd && start < bEnd && a[start] === b[start]) start++;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) { aEnd--; bEnd--; }

  const ops = [];
  if (start > 0) ops.push({ op: 'eq', aStart: 0, aEnd: start, bStart: 0, bEnd: start, lines: a.slice(0, start) });

  const midA = a.slice(start, aEnd);
  const midB = b.slice(start, bEnd);
  if (midA.length || midB.length) {
    const midOps = myersDiff(midA, midB);
    for (const m of midOps) {
      ops.push({
        op: m.op,
        aStart: start + m.aStart,
        aEnd: start + m.aEnd,
        bStart: start + m.bStart,
        bEnd: start + m.bEnd,
        lines: m.lines,
      });
    }
  }

  if (aEnd < a.length) {
    ops.push({ op: 'eq', aStart: aEnd, aEnd: a.length, bStart: bEnd, bEnd: b.length, lines: a.slice(aEnd) });
  }
  return coalesceOps(ops);
}

function coalesceOps(ops) {
  const out = [];
  for (const o of ops) {
    if (!o.lines.length) continue;
    const prev = out[out.length - 1];
    if (prev && prev.op === o.op) {
      prev.aEnd = o.aEnd;
      prev.bEnd = o.bEnd;
      prev.lines = prev.lines.concat(o.lines);
    } else {
      out.push({ ...o, lines: o.lines.slice() });
    }
  }
  return out;
}

function myersDiff(a, b) {
  const N = a.length;
  const M = b.length;
  if (N === 0) return [{ op: 'ins', aStart: 0, aEnd: 0, bStart: 0, bEnd: M, lines: b.slice() }];
  if (M === 0) return [{ op: 'del', aStart: 0, aEnd: N, bStart: 0, bEnd: 0, lines: a.slice() }];

  const max = N + M;
  // Fall back to whole-block replacement only on huge completely rewritten files (>4000 edit steps).
  const limit = Math.min(max, 4000);
  const offset = limit;
  let v = new Int32Array(2 * limit + 1);
  v.fill(-1);
  v[offset + 1] = 0;
  const trace = [];

  let foundD = -1;
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const idx = offset + k;
      let x;
      if (k === -d || (k !== d && v[idx - 1] < v[idx + 1])) {
        x = v[idx + 1];
      } else {
        x = v[idx - 1] + 1;
      }
      let y = x - k;
      while (x < N && y < M && a[x] === b[y]) { x++; y++; }
      v[idx] = x;
      if (x >= N && y >= M) { foundD = d; break; }
    }
    if (foundD >= 0) break;
  }

  if (foundD < 0) {
    return [
      { op: 'del', aStart: 0, aEnd: N, bStart: 0, bEnd: 0, lines: a.slice() },
      { op: 'ins', aStart: N, aEnd: N, bStart: 0, bEnd: M, lines: b.slice() },
    ];
  }

  // Backtrack Myers trace
  const steps = [];
  let x = N;
  let y = M;
  for (let d = foundD; d > 0; d--) {
    const prevV = trace[d];
    const k = x - y;
    const idx = offset + k;
    let prevK;
    if (k === -d || (k !== d && prevV[idx - 1] < prevV[idx + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevV[offset + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      steps.push({ op: 'eq', aStart: x - 1, aEnd: x, bStart: y - 1, bEnd: y, lines: [a[x - 1]] });
      x--; y--;
    }
    if (x === prevX) {
      steps.push({ op: 'ins', aStart: x, aEnd: x, bStart: y - 1, bEnd: y, lines: [b[y - 1]] });
      y--;
    } else {
      steps.push({ op: 'del', aStart: x - 1, aEnd: x, bStart: y, bEnd: y, lines: [a[x - 1]] });
      x--;
    }
  }
  while (x > 0 && y > 0) {
    steps.push({ op: 'eq', aStart: x - 1, aEnd: x, bStart: y - 1, bEnd: y, lines: [a[x - 1]] });
    x--; y--;
  }
  steps.reverse();
  return coalesceOps(steps);
}

/**
 * Format a compact unified diff string with `context` lines around each hunk.
 */
export function unifiedDiff(oldText, newText, { oldName = 'before', newName = 'after', context = 2 } = {}) {
  if (oldText === newText) return '';
  const a = splitLines(oldText || '');
  const b = splitLines(newText || '');
  const ops = diffLineArrays(a, b);

  // Convert ops to flat annotated line records
  const flat = [];
  let aLine = 1;
  let bLine = 1;
  for (const o of ops) {
    for (const line of o.lines) {
      if (o.op === 'eq') flat.push({ op: ' ', text: line, a: aLine++, b: bLine++ });
      else if (o.op === 'del') flat.push({ op: '-', text: line, a: aLine++, b: bLine });
      else flat.push({ op: '+', text: line, a: aLine, b: bLine++ });
    }
  }

  // Find change spans and expand by context
  const spans = [];
  for (let i = 0; i < flat.length; i++) {
    if (flat[i].op === ' ') continue;
    const from = Math.max(0, i - context);
    let j = i;
    while (j < flat.length && flat[j].op !== ' ') j++;
    const to = Math.min(flat.length, j + context);
    if (spans.length && from <= spans[spans.length - 1][1]) {
      spans[spans.length - 1][1] = to;
    } else {
      spans.push([from, to]);
    }
    i = j - 1;
  }

  if (!spans.length) return '';
  const out = [`--- ${oldName}`, `+++ ${newName}`];
  for (const [from, to] of spans) {
    const slice = flat.slice(from, to);
    const aStart = slice[0].a;
    const bStart = slice[0].b;
    const aCount = slice.filter((r) => r.op !== '+').length;
    const bCount = slice.filter((r) => r.op !== '-').length;
    out.push(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`);
    for (const row of slice) {
      out.push(row.op + row.text.replace(/\n$/, ''));
    }
  }
  return out.join('\n') + '\n';
}

/**
 * Extract change regions relative to `base` from `diffLineArrays(base, target)`.
 * Each region has { aStart, aEnd, lines } representing replacing base[aStart..aEnd] with `lines`.
 */
function extractChanges(base, target) {
  const ops = diffLineArrays(base, target);
  const changes = [];
  for (const o of ops) {
    if (o.op === 'eq') continue;
    const prev = changes[changes.length - 1];
    if (prev && prev.aEnd === o.aStart) {
      prev.aEnd = o.aEnd;
      if (o.op === 'ins') prev.lines = prev.lines.concat(o.lines);
    } else {
      changes.push({
        aStart: o.aStart,
        aEnd: o.aEnd,
        lines: o.op === 'ins' ? o.lines.slice() : [],
      });
    }
  }
  return changes;
}

/**
 * Pure-JS 3-way merge: merge `ours` and `theirs` relative to common ancestor `base`.
 * Returns { ok: boolean, content: string, conflicts: Array<{ baseStart, baseEnd, ours, theirs }> }.
 */
export function merge3(baseText, oursText, theirsText) {
  if (oursText === theirsText) return { ok: true, content: oursText, conflicts: [] };
  if (baseText === oursText) return { ok: true, content: theirsText, conflicts: [] };
  if (baseText === theirsText) return { ok: true, content: oursText, conflicts: [] };

  const base = splitLines(baseText);
  const ours = splitLines(oursText);
  const theirs = splitLines(theirsText);

  const cOurs = extractChanges(base, ours);
  const cTheirs = extractChanges(base, theirs);

  const out = [];
  const conflicts = [];
  let i = 0;
  let j = 0;
  let pos = 0;

  const overlaps = (x, y) => {
    // Two zero-length insertions at the exact same base offset conflict unless identical.
    if (x.aStart === x.aEnd && y.aStart === y.aEnd) return x.aStart === y.aStart;
    // Insertion strictly inside a deletion/replacement overlaps; insertion at boundary of edit also treated carefully.
    if (x.aStart === x.aEnd) return x.aStart >= y.aStart && x.aStart <= y.aEnd;
    if (y.aStart === y.aEnd) return y.aStart >= x.aStart && y.aStart <= x.aEnd;
    return x.aStart < y.aEnd && y.aStart < x.aEnd;
  };

  while (i < cOurs.length || j < cTheirs.length) {
    const o = cOurs[i];
    const t = cTheirs[j];

    if (o && (!t || (o.aEnd <= t.aStart && !overlaps(o, t)))) {
      while (pos < o.aStart) out.push(base[pos++]);
      out.push(...o.lines);
      pos = o.aEnd;
      i++;
      continue;
    }
    if (t && (!o || (t.aEnd <= o.aStart && !overlaps(o, t)))) {
      while (pos < t.aStart) out.push(base[pos++]);
      out.push(...t.lines);
      pos = t.aEnd;
      j++;
      continue;
    }

    // Group transitively overlapping hunks from both sides
    let spanStart = Math.min(o.aStart, t.aStart);
    let spanEnd = Math.max(o.aEnd, t.aEnd);
    const oGroup = [o];
    const tGroup = [t];
    i++; j++;
    let extended = true;
    while (extended) {
      extended = false;
      while (i < cOurs.length && (cOurs[i].aStart < spanEnd || (cOurs[i].aStart === spanEnd && cOurs[i].aStart === cOurs[i].aEnd))) {
        oGroup.push(cOurs[i]);
        spanEnd = Math.max(spanEnd, cOurs[i].aEnd);
        i++;
        extended = true;
      }
      while (j < cTheirs.length && (cTheirs[j].aStart < spanEnd || (cTheirs[j].aStart === spanEnd && cTheirs[j].aStart === cTheirs[j].aEnd))) {
        tGroup.push(cTheirs[j]);
        spanEnd = Math.max(spanEnd, cTheirs[j].aEnd);
        j++;
        extended = true;
      }
    }

    while (pos < spanStart) out.push(base[pos++]);

    const applyGroup = (group) => {
      const res = [];
      let p = spanStart;
      for (const g of group) {
        while (p < g.aStart) res.push(base[p++]);
        res.push(...g.lines);
        p = g.aEnd;
      }
      while (p < spanEnd) res.push(base[p++]);
      return res;
    };

    const oursChunk = applyGroup(oGroup);
    const theirsChunk = applyGroup(tGroup);
    if (oursChunk.length === theirsChunk.length && oursChunk.every((l, idx) => l === theirsChunk[idx])) {
      out.push(...oursChunk);
    } else {
      conflicts.push({
        baseStart: spanStart + 1,
        baseEnd: spanEnd,
        ours: oursChunk.join(''),
        theirs: theirsChunk.join(''),
      });
      out.push(...oursChunk);
    }
    pos = spanEnd;
  }

  while (pos < base.length) out.push(base[pos++]);
  return { ok: conflicts.length === 0, content: out.join(''), conflicts };
}

/**
 * Replay an ordered subset of recorded steps onto `baselineFiles` (Record<relPath, string|null>).
 * Each step has `{ id, title, files: Record<relPath, { pre: string|null, post: string|null }> }`.
 * Returns `{ ok, files, conflicts }`.
 */
export function replaySteps(baselineFiles, allSteps, selectedIds) {
  const wanted = new Set(selectedIds.map(String));
  const files = { ...baselineFiles };
  const conflicts = [];

  for (const step of allSteps) {
    if (!wanted.has(String(step.id))) continue;
    for (const [relPath, change] of Object.entries(step.files || {})) {
      const cur = relPath in files ? files[relPath] : null;
      const { pre, post } = change;

      // Exact match fast path
      if (cur === pre) {
        files[relPath] = post;
        continue;
      }

      // File created in this step
      if (pre === null && post !== null) {
        if (cur === null || cur === post) {
          files[relPath] = post;
        } else {
          conflicts.push({ stepId: String(step.id), title: step.title, file: relPath, reason: 'File already exists with different content' });
        }
        continue;
      }

      // File deleted in this step
      if (pre !== null && post === null) {
        if (cur === null || cur === pre) {
          files[relPath] = null;
        } else {
          conflicts.push({ stepId: String(step.id), title: step.title, file: relPath, reason: 'File was modified differently and cannot be cleanly deleted' });
        }
        continue;
      }

      // Both pre and post are strings, but cur differs from pre (an earlier step on this file was skipped/declined)
      if (cur === null) {
        conflicts.push({ stepId: String(step.id), title: step.title, file: relPath, reason: 'File does not exist without an earlier step' });
        continue;
      }

      const merged = merge3(pre, cur, post);
      if (merged.ok) {
        files[relPath] = merged.content;
      } else {
        conflicts.push({
          stepId: String(step.id),
          title: step.title,
          file: relPath,
          reason: `Overlapping edit in ${relPath} (${merged.conflicts.length} conflict${merged.conflicts.length === 1 ? '' : 's'})`,
        });
      }
    }
  }

  return { ok: conflicts.length === 0, files, conflicts };
}

/**
 * Write a replayed file map (`Record<relPath, string|null>`) to `projectRoot`,
 * touching ONLY files whose content actually differs on disk (fast HMR!).
 * Returns list of relative paths actually written/deleted.
 */
export function applyFilesToDisk(projectRoot, fileMap) {
  projectRoot = resolve(projectRoot);
  const touched = [];
  for (const [relPath, content] of Object.entries(fileMap)) {
    const abs = resolve(projectRoot, relPath);
    if (abs !== projectRoot && !abs.startsWith(projectRoot + sep)) {
      throw new Error(`Refusing to write outside project root: ${relPath}`);
    }
    if (content === null) {
      if (existsSync(abs)) {
        rmSync(abs, { force: true });
        touched.push(relPath);
      }
    } else {
      const existing = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
      if (existing !== content) {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, 'utf8');
        touched.push(relPath);
      }
    }
  }
  return touched;
}

/**
 * Build a combined source diff string for a step's file map.
 */
export function formatStepSourceDiff(stepFiles) {
  const parts = [];
  for (const [relPath, { pre, post }] of Object.entries(stepFiles || {})) {
    const d = unifiedDiff(pre ?? '', post ?? '', {
      oldName: pre === null ? '/dev/null' : `a/${relPath}`,
      newName: post === null ? '/dev/null' : `b/${relPath}`,
      context: 2,
    });
    if (d) parts.push(d.trimEnd());
  }
  return parts.join('\n\n') + (parts.length ? '\n' : '');
}
