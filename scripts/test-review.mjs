// End-to-end tests for the live-updating HTML review framework, 3-way patch replay,
// PC/Phone snapshots, HTML/CSS diffing, dev-server live rebasing, and zero-slop UI check.
// Run: node scripts/test-review.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { merge3, replaySteps } from './patches.mjs';
import { serveLiveReview } from './review.mjs';
import { initSession, recordStep, undoStep } from './session.mjs';
import { diffPages, openBrowser, RULES, scanView } from './unslop.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(join(tmpdir(), 'unslop-review-test-'));
let browser;

function makePageHtml({ eyebrow = true, leftBorders = true, buttonText = 'Submit', extraNote = false } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Repairs</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; color: #15171a; margin: 0; background: #fff; }
  main { max-width: 720px; margin: 0 auto; padding: 24px; }
  header { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .eyebrow { text-transform: uppercase; letter-spacing: 0.1em; font-size: 11px; color: #6366f1; font-weight: 700; display: block; margin-bottom: 4px; }
  h1 { margin: 0; font-size: 24px; }
  .primary { background: #15171a; color: #fff; border: 0; border-radius: 6px; padding: 8px 14px; font-weight: 600; }
  ul { list-style: none; padding: 0; margin: 16px 0 0; display: grid; gap: 8px; }
  .card { ${leftBorders ? 'border-left: 5px solid var(--c); ' : ''}border-radius: 6px; background: #f5f6f7; padding: 12px 14px; display: flex; justify-content: space-between; align-items: center; }
  .photo { width: 64px; height: 48px; object-fit: cover; border-radius: 4px; }
  @media (max-width: 600px) {
    main { padding: 14px; }
    .card { flex-direction: column; align-items: flex-start; gap: 6px; }
  }
</style>
</head>
<body>
<main>
  <header>
    <div>
      ${eyebrow ? '<span class="eyebrow">WORKSHOP OVERVIEW</span>\n      ' : ''}<h1>Repairs due today</h1>
    </div>
    <button class="primary">${buttonText}</button>
  </header>
  ${extraNote ? '<p class="extra">Temporary test note</p>\n  ' : ''}<ul>
    <li class="card" style="--c:#3b82f6"><div><h2>Gravel bike, new chain</h2><p>Ivo Petrov</p></div><img class="photo" src="cabin.jpg" alt="Workshop cabin" width="64" height="48"></li>
    <li class="card" style="--c:#f59e0b"><div><h2>Cargo bike, brake pads</h2><p>Selma Aydin</p></div><span>€62</span></li>
  </ul>
</main>
</body>
</html>
`;
}

async function run() {
  // ---------- 1. Unit tests for pure-JS 3-way merge & patch replay ----------
  {
    const base = 'line1\nline2\nline3\nline4\nline5\n';
    const step1Post = 'line1\nLINE2-EDITED\nline3\nline4\nline5\n';
    const step2Post = 'line1\nLINE2-EDITED\nline3\nline4\nLINE5-EDITED\n';
    const merged = merge3(step1Post, base, step2Post);
    assert.equal(merged.ok, true);
    assert.equal(merged.content, 'line1\nline2\nline3\nline4\nLINE5-EDITED\n');

    // Genuine overlapping conflict
    const conflictA = 'line1\nCHANGED-A\nline3\n';
    const conflictB = 'line1\nCHANGED-B\nline3\n';
    const res = merge3('line1\nline2\nline3\n', conflictA, conflictB);
    assert.equal(res.ok, false);
    assert.equal(res.conflicts.length, 1);

    // Replay subset [2] without [1]
    const replayed = replaySteps(
      { 'a.txt': base },
      [
        { id: '1', title: 'Edit line 2', files: { 'a.txt': { pre: base, post: step1Post } } },
        { id: '2', title: 'Edit line 5', files: { 'a.txt': { pre: step1Post, post: step2Post } } },
      ],
      ['2']
    );
    assert.equal(replayed.ok, true);
    assert.equal(replayed.files['a.txt'], 'line1\nline2\nline3\nline4\nLINE5-EDITED\n');
    console.log('ok   3-way merge and independent step replay');
  }

  browser = await openBrowser();

  // ---------- 2. End-to-end live review on a local HTML site (PC + Phone + Live Decline Rebase) ----------
  {
    const proj = join(temp, 'local-site');
    const sessionDir = join(proj, '.unslop', 'review');
    mkdirSync(proj, { recursive: true });
    copyFileSync(join(REPO_ROOT, 'examples/photos/cabin.jpg'), join(proj, 'cabin.jpg'));
    const indexFile = join(proj, 'index.html');
    writeFileSync(indexFile, makePageHtml({ eyebrow: true, leftBorders: true, buttonText: 'Submit' }));

    // Init session
    const init = await initSession(indexFile, { out: sessionDir, root: proj, browser }, { openBrowser });
    assert.deepEqual(init.session.viewports, ['1440x900', '390x844']);
    assert.ok(init.views['1440x900'].html.includes('/__assets/'), 'Local photo should be cached into /__assets/');
    assert.ok(init.views['1440x900'].html.includes('WORKSHOP OVERVIEW'));
    assert.ok(init.views['390x844'].html.includes('WORKSHOP OVERVIEW'));

    // Step 1: Remove eyebrow (#14)
    writeFileSync(indexFile, makePageHtml({ eyebrow: false, leftBorders: true, buttonText: 'Submit' }));
    const s1 = await recordStep(sessionDir, { rule: 14, title: 'Remove eyebrow label', browser }, { openBrowser, rules: RULES });
    assert.ok(s1.viewDiffs['1440x900'].htmlDiff.includes('-      <span class="eyebrow">WORKSHOP OVERVIEW</span>') || s1.viewDiffs['1440x900'].htmlDiff.includes('WORKSHOP OVERVIEW'));
    assert.ok(s1.viewDiffs['1440x900'].rulesDelta.fixed.includes(14), 'Step 1 should fix rule #14');

    // Step 2: Remove colored left borders (#1) in the SAME file!
    writeFileSync(indexFile, makePageHtml({ eyebrow: false, leftBorders: false, buttonText: 'Submit' }));
    const s2 = await recordStep(sessionDir, { rule: 1, title: 'Remove colored left borders', browser }, { openBrowser, rules: RULES });
    assert.ok(s2.viewDiffs['1440x900'].cssDiff.includes('border-left'), 'Step 2 CSS diff should show border-left removal');
    assert.ok(s2.viewDiffs['1440x900'].rulesDelta.fixed.includes(1), 'Step 2 should fix rule #1');

    // Step 3: Name button action (#16) in the SAME file!
    writeFileSync(indexFile, makePageHtml({ eyebrow: false, leftBorders: false, buttonText: 'Add repair' }));
    const s3 = await recordStep(sessionDir, { rule: 16, title: 'Rename submit button', browser }, { openBrowser, rules: RULES });
    assert.ok(s3.viewDiffs['1440x900'].htmlDiff.includes('Add repair'));
    assert.ok(s3.viewDiffs['1440x900'].rulesDelta.fixed.includes(16), 'Step 3 should fix rule #16');

    // Step 4 + undo test
    writeFileSync(indexFile, makePageHtml({ eyebrow: false, leftBorders: false, buttonText: 'Add repair', extraNote: true }));
    await recordStep(sessionDir, { rule: 2, title: 'Temporary note', browser }, { openBrowser, rules: RULES });
    const undone = undoStep(sessionDir);
    assert.equal(undone.undone.index, 4);
    assert.ok(!readFileSync(indexFile, 'utf8').includes('Temporary test note'));

    // Start live review server
    let ready;
    const readyPromise = new Promise((r) => { ready = r; });
    const finishPromise = serveLiveReview(sessionDir, { 'no-open': true, onReady: ready }, { openBrowser });
    const { url } = await readyPromise;

    // Verify Step 1 initially
    const step0 = await (await fetch(`${url}/api/step/0`)).json();
    assert.equal(step0.beforeKey, 'base');
    assert.equal(step0.afterKey, '1');

    // User says NO (Decline) to Step 1!
    await fetch(`${url}/api/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: '1', status: 'declined', note: 'Keep the eyebrow for now' }),
    });

    // Now view Step 2 -> MUST LIVE-UPDATE WITHOUT STEP 1!!
    const step1 = await (await fetch(`${url}/api/step/1`)).json();
    assert.equal(step1.beforeKey, 'base', 'After declining #1, Step 2 Before must be base (not 1)');
    assert.equal(step1.afterKey, '2', 'After declining #1, Step 2 After must be 2 (not 1-2)');
    assert.deepEqual(step1.excludedPrior, ['1']);
    assert.equal(step1.conflict, null);

    // Fetch live PC AND Phone HTML frames for Step 2 After (`2`)!
    const frame2Pc = await (await fetch(`${url}/frame/2/1440x900?side=after`)).text();
    const frame2Phone = await (await fetch(`${url}/frame/2/390x844?side=after`)).text();
    assert.ok(frame2Pc.includes('WORKSHOP OVERVIEW'), 'Declined #1 eyebrow MUST still appear in Step 2 PC HTML');
    assert.ok(frame2Phone.includes('WORKSHOP OVERVIEW'), 'Declined #1 eyebrow MUST still appear in Step 2 Phone HTML');
    assert.ok(!frame2Pc.includes('border-left: 5px'), 'Step 2 left border removal MUST be applied in Step 2 PC HTML');
    assert.ok(!frame2Phone.includes('border-left: 5px'), 'Step 2 left border removal MUST be applied in Step 2 Phone HTML');

    // Verify asset route works
    const assetMatch = frame2Pc.match(/\/__assets\/[a-zA-Z0-9._-]+/);
    assert.ok(assetMatch, 'Frame should reference cached asset');
    const assetRes = await fetch(`${url}${assetMatch[0]}`);
    assert.equal(assetRes.status, 200);

    // Accept Step 2 and Step 3
    await fetch(`${url}/api/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bulk: { '2': 'accepted', '3': 'accepted' } }),
    });

    // Step 3 must now be Before='2' -> After='2-3' (Step 1 STILL excluded!)
    const step2 = await (await fetch(`${url}/api/step/2`)).json();
    assert.equal(step2.beforeKey, '2');
    assert.equal(step2.afterKey, '2-3');
    const frame23Pc = await (await fetch(`${url}/frame/2-3/1440x900?side=after`)).text();
    assert.ok(frame23Pc.includes('WORKSHOP OVERVIEW'), 'Declined #1 MUST stay excluded in Step 3');
    assert.ok(!frame23Pc.includes('border-left: 5px'), 'Accepted #2 MUST stay applied in Step 3');
    assert.ok(frame23Pc.includes('Add repair'), 'Step 3 button rename MUST be applied');

    // Summary must show combined Base -> 2-3
    const summary = await (await fetch(`${url}/api/summary`)).json();
    assert.equal(summary.beforeKey, 'base');
    assert.equal(summary.afterKey, '2-3');
    assert.ok(summary.views['1440x900'].diff.cssDiff.includes('border-left'));
    assert.ok(summary.views['1440x900'].diff.htmlDiff.includes('Add repair'));
    assert.ok(!summary.views['1440x900'].diff.htmlDiff.includes('WORKSHOP OVERVIEW'), 'Declined #1 must NOT appear in final combined diff');

    // Self-check our own live review Web UI for AI slop on Desktop (1440x900) and Mobile (390x844)!
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      const check = await scanView(browser, url, { width: w, height: h, delay: 0 });
      const high = check.findings.filter((f) => f.confidence === 'high');
      assert.equal(high.length, 0, `Review UI at ${w}x${h} had high-confidence slop findings: ${high.map((f) => `#${f.rule} ${f.message}`).join('; ')}`);
    }
    console.log('ok   Review UI itself passes unslop scan at 1440x900 and 390x844 (0 measured findings)');

    // Finish review -> verifies workspace files on disk match ONLY accepted changes (#2 + #3, NOT #1!)
    const finishRes = await fetch(`${url}/api/finish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        target: indexFile,
        summary: { accepted: 2, declined: 1, pending: 0, withNotes: 1 },
        items: [
          { id: '1', rule: 14, title: 'Remove eyebrow label', file: 'index.html', status: 'declined', note: 'Keep the eyebrow for now' },
          { id: '2', rule: 1, title: 'Remove colored left borders', file: 'index.html', status: 'accepted', note: '' },
          { id: '3', rule: 16, title: 'Rename submit button', file: 'index.html', status: 'accepted', note: '' },
        ],
        generalNote: '',
      }),
    });
    const finishJson = await finishRes.json();
    assert.equal(finishJson.ok, true);
    const done = await finishPromise;
    assert.ok(existsSync(done.decisionsFile));

    const finalDiskHtml = readFileSync(indexFile, 'utf8');
    assert.ok(finalDiskHtml.includes('WORKSHOP OVERVIEW'), 'Declined #1 must be reverted on disk');
    assert.ok(!finalDiskHtml.includes('border-left: 5px'), 'Accepted #2 must remain applied on disk');
    assert.ok(finalDiskHtml.includes('Add repair'), 'Accepted #3 must remain applied on disk');
    console.log('ok   Local-file live review (decline rebase, PC/Phone frames, auto-apply on finish)');
  }

  // ---------- 3. End-to-end live review against a running HTTP dev server (targetType: 'url') ----------
  {
    const proj = join(temp, 'dev-server-site');
    const sessionDir = join(proj, '.unslop', 'review');
    mkdirSync(proj, { recursive: true });
    copyFileSync(join(REPO_ROOT, 'examples/photos/cabin.jpg'), join(proj, 'cabin.jpg'));
    const indexFile = join(proj, 'index.html');
    writeFileSync(indexFile, makePageHtml({ eyebrow: true, leftBorders: true, buttonText: 'Submit' }));

    // Simulated live dev server reading from disk on every request
    const devServer = createServer((req, res) => {
      if (req.url === '/cabin.jpg') {
        res.writeHead(200, { 'content-type': 'image/jpeg' }).end(readFileSync(join(proj, 'cabin.jpg')));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(readFileSync(indexFile, 'utf8'));
    });
    await new Promise((r) => devServer.listen(0, '127.0.0.1', r));
    const devUrl = `http://127.0.0.1:${devServer.address().port}/`;

    try {
      await initSession(devUrl, { out: sessionDir, root: proj, browser }, { openBrowser });
      writeFileSync(indexFile, makePageHtml({ eyebrow: false, leftBorders: true, buttonText: 'Submit' }));
      await recordStep(sessionDir, { rule: 14, title: 'Remove eyebrow label', browser }, { openBrowser, rules: RULES });
      writeFileSync(indexFile, makePageHtml({ eyebrow: false, leftBorders: false, buttonText: 'Submit' }));
      await recordStep(sessionDir, { rule: 1, title: 'Remove colored left borders', browser }, { openBrowser, rules: RULES });

      let ready;
      const readyPromise = new Promise((r) => { ready = r; });
      const finishPromise = serveLiveReview(sessionDir, { 'no-open': true, onReady: ready }, { openBrowser });
      const { url } = await readyPromise;

      // Decline #1 -> Step 2 must live-rebuild through the running dev server WITHOUT #1!
      await fetch(`${url}/api/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: '1', status: 'declined', note: '' }),
      });
      const step1 = await (await fetch(`${url}/api/step/1`)).json();
      assert.equal(step1.beforeKey, 'base');
      assert.equal(step1.afterKey, '2');
      const liveFrame = await (await fetch(`${url}/frame/2/1440x900?side=after`)).text();
      assert.ok(liveFrame.includes('WORKSHOP OVERVIEW'), 'Dev server live-rebase must restore declined #1');
      assert.ok(!liveFrame.includes('border-left: 5px'), 'Dev server live-rebase must apply #2');

      // Finish with only #2 accepted
      await fetch(`${url}/api/finish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          target: devUrl,
          summary: { accepted: 1, declined: 1, pending: 0, withNotes: 0 },
          items: [
            { id: '1', rule: 14, title: 'Remove eyebrow label', file: 'index.html', status: 'declined', note: '' },
            { id: '2', rule: 1, title: 'Remove colored left borders', file: 'index.html', status: 'accepted', note: '' },
          ],
          generalNote: '',
        }),
      });
      await finishPromise;
      const disk = readFileSync(indexFile, 'utf8');
      assert.ok(disk.includes('WORKSHOP OVERVIEW'));
      assert.ok(!disk.includes('border-left: 5px'));
      console.log('ok   Live dev-server URL review (live disk sync, HMR rebase, finish apply)');
    } finally {
      devServer.closeAllConnections();
      devServer.close();
    }
  }

  // ---------- 4. Direct HTML diff command ----------
  {
    const d = await diffPages(
      join(REPO_ROOT, 'examples/01-before.html'),
      join(REPO_ROOT, 'examples/01-after.html'),
      { browser }
    );
    assert.ok(d.viewDiffs['1440x900'].cssDiff.includes('border-left'));
    assert.ok(d.viewDiffs['1440x900'].rulesDelta.fixed.includes(1));
    assert.ok(d.viewDiffs['390x844'].rulesDelta.fixed.includes(1));
    assert.ok(d.md.includes('### CSS diff'));
    console.log('ok   Direct HTML/CSS/rule diff (PC + Phone)');
  }

  console.log('\nAll live review framework tests passed');
}

try {
  await run();
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
}
