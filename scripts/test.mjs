// Every example "before" must trip its own rule. Every "after" must have no measured finding at all, for any rule.
// Run: node scripts/test.mjs [--browser chrome|firefox] [rule numbers]   e.g.: node scripts/test.mjs --browser firefox 7 10
import { mkdtempSync, rmSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser, pages, RULES, scanView, serve } from './unslop.mjs';

const JUDGED = [4, 19]; // the scanner can only suggest these
const DESKTOP = [15, 25]; // phones have no classic scrollbar and no mouse
const STEPS = { 3: 'click:#new;click:#assign', 15: 'click:#all' };

const rawArgs = process.argv.slice(2);
let wantBrowser;
const only = [];
for (let i = 0; i < rawArgs.length; i++) {
  if (rawArgs[i] === '--browser' && rawArgs[i + 1]) wantBrowser = rawArgs[++i];
  else only.push(Number(rawArgs[i]));
}

const site = await serve(join(dirname(fileURLToPath(import.meta.url)), '../examples'));
const browser = await openBrowser(wantBrowser ? { browser: wantBrowser } : undefined);
const temp = mkdtempSync(join(tmpdir(), 'unslop-test-'));
const jobs = (only.length ? only : Object.keys(RULES).map(Number)).flatMap((rule) => ['before', 'after'].flatMap((kind) => [[1440, 900], [390, 844]].map(([width, height]) => ({ rule, kind, width, height }))))
  .filter((j) => j.kind === 'after' || j.width > 700 || !DESKTOP.includes(j.rule));
let failed = 0;
const worker = async () => {
  for (let job; (job = jobs.shift()); ) {
    const { rule, kind, width, height } = job;
    const page = `${String(rule).padStart(2, '0')}-${kind}.html`, url = `${site.url}/${page}`;
    let line;
    try {
      const { findings } = await scanView(browser, url, { width, height, steps: STEPS[rule], delay: [7, 10].includes(rule) ? 500 : 0 });
      if (rule === 29 && width > 700) {
        const { off } = await pages([url, `${url}?p=cards`, `${url}?p=settings`], { browser, out: join(temp, kind) });
        if (off) findings.push({ rule: 29, confidence: 'high', id: '29a', message: `${off} pages differ`, selector: '' });
      }
      const measured = findings.filter((f) => f.confidence === 'high');
      const ok = kind === 'after' ? !measured.length : (rule === 29 && width < 700) || findings.some((f) => f.rule === rule && (f.confidence === 'high' || JUDGED.includes(rule)));
      line = `${ok ? 'ok  ' : 'FAIL'} ${page} ${width}px  ${findings.map((f) => `${f.id}${f.confidence === 'high' ? '' : '?'}`).join(' ')}`;
      if (!ok) { failed++; line += '\n' + measured.map((f) => `       ${f.id} ${f.message} ${f.selector}`).join('\n'); }
    } catch (e) { failed++; line = `FAIL ${page} ${width}px  ${e.message}`; }
    console.log(line);
  }
};
await Promise.all(Array.from({ length: Math.max(2, Math.min(browser.engine === 'firefox' ? 4 : 12, cpus().length / 2)) }, worker));
await browser.close();
site.close();
rmSync(temp, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : `All passed (${browser.engine})`);
process.exitCode = failed ? 1 : 0;
