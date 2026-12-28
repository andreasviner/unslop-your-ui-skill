#!/usr/bin/env node
// Screenshots a page, records how it loads, and lists candidate problems for the 30 rules.
// No dependencies: needs Node 22+ and an installed Chrome, Chromium, Edge, Brave, or Firefox.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DETECT = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'detect.js'), 'utf8');
export const RULES = {
  1: 'No colored left borders', 2: 'Delete extra text', 3: 'Never nest modals', 4: 'Write plain copy',
  5: 'Critique it, then delete more', 6: 'Badges are for exceptions', 7: 'No layout shift',
  8: 'Make the full row clickable', 9: 'Study real apps', 10: 'Use one skeleton',
  11: 'No glows or gradients', 12: 'Emoji are not icons', 13: 'No fake live dots', 14: 'No eyebrow labels',
  15: 'Fix your scrollbar', 16: 'Buttons name the action', 17: 'Use fewer font sizes', 18: 'Avoid unusual characters',
  19: "Don't invent numbers", 20: 'Reuse components',
  21: "Don't draw your photos", 22: 'Never use the sparkles icon', 23: 'Write dates and numbers one way',
  24: 'Use color only for meaning', 25: 'Highlight rows on hover', 26: 'One primary button', 27: 'Delete AI words',
  28: 'Use fewer borders', 29: 'Keep every page the same width', 30: 'Align everything exactly',
};
const HELP = `Usage:
  unslop.mjs scan <url | file.html | folder> [options]
  unslop.mjs pages <page> <page> ... [options]      compare width, position and type across pages
  unslop.mjs pages <url> --tabs <css> [options]     compare all tabs on one page
  unslop.mjs compare <before-dir> <after-dir>

A page is a URL, optionally with steps: "http://localhost:3000 | text:Settings"

Options:
  --out <dir>        Where to write (default .unslop/<time>)
  --viewport <list>  Default 1440x900,390x844 (pages: 1440x900)
  --delay <ms>       Hold back images and API calls so loading states show (default 900, 0 = off)
  --do <steps>       Reach a state first, and film that instead of the first load. Steps separated by ";":
                     click:<css>  text:<visible label>  type:<css>=<value>  hover:<css>  press:<key>  wait:<ms>
  --tabs <css>       With pages: click each matching visible tab on one URL and compare widths
  --root <dir>       Folder to serve when the target is a file (default: the file's folder)
  --browser <name>   Browser to use: chrome, firefox, or a binary path (auto-detects by default)
  --cdp <url>        Use a browser already started with --remote-debugging-port (Chrome CDP or Firefox BiDi)

Environment: UNSLOP_BROWSER, CHROME_PATH (or CHROME_BIN), FIREFOX_PATH (or FIREFOX_BIN),
             UNSLOP_CHROME_ARGS (e.g. "--no-sandbox"), UNSLOP_FIREFOX_ARGS`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEYS = { Escape: 27, Enter: 13, Tab: 9, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Backspace: 8, Delete: 46, Space: 32 };
const BIDI_KEYS = { Escape: '\uE00C', Enter: '\uE007', Tab: '\uE004', ArrowDown: '\uE015', ArrowUp: '\uE013', ArrowLeft: '\uE012', ArrowRight: '\uE014', Backspace: '\uE003', Delete: '\uE017', Space: ' ' };

// ---------- Browser discovery ----------
function findChromeBin() {
  const local = process.env.LOCALAPPDATA || '', pf = process.env.PROGRAMFILES || 'C:\\Program Files', pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const fixed = [
    process.env.CHROME_PATH || process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ...[pf, pf86, local].flatMap((d) => [join(d, 'Google/Chrome/Application/chrome.exe'), join(d, 'Microsoft/Edge/Application/msedge.exe'), join(d, 'BraveSoftware/Brave-Browser/Application/brave.exe')]),
  ];
  const onPath = (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':')
    .flatMap((d) => ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser', 'brave'].map((n) => join(d, n)));
  return [...fixed, ...onPath].find((p) => p && existsSync(p));
}

function findFirefoxBin() {
  const local = process.env.LOCALAPPDATA || '', pf = process.env.PROGRAMFILES || 'C:\\Program Files', pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const fixed = [
    process.env.FIREFOX_PATH || process.env.FIREFOX_BIN,
    '/Applications/Firefox.app/Contents/MacOS/firefox', '/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox', '/Applications/Firefox Nightly.app/Contents/MacOS/firefox',
    ...[pf, pf86, local].flatMap((d) => [join(d, 'Mozilla Firefox/firefox.exe'), join(d, 'Firefox Developer Edition/firefox.exe'), join(d, 'Firefox Nightly/firefox.exe')]),
  ];
  const onPath = (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':')
    .flatMap((d) => ['firefox', 'firefox-esr', 'firefox-developer-edition', 'firefox-nightly'].map((n) => join(d, n)));
  return [...fixed, ...onPath].find((p) => p && existsSync(p));
}

function findBrowser(want) {
  const spec = want || process.env.UNSLOP_BROWSER;
  if (spec) {
    if (/^(chrome|chromium|edge|brave)$/i.test(spec)) {
      const bin = findChromeBin();
      if (!bin) throw new Error('No Chrome, Chromium, Edge or Brave found. Set CHROME_PATH.');
      return { engine: 'chrome', bin };
    }
    if (/^firefox$/i.test(spec)) {
      const bin = findFirefoxBin();
      if (!bin) throw new Error('No Firefox found. Set FIREFOX_PATH.');
      return { engine: 'firefox', bin };
    }
    if (existsSync(spec)) return { engine: /firefox|librewolf|waterfox|zen/i.test(basename(spec)) ? 'firefox' : 'chrome', bin: spec };
    throw new Error(`Browser "${spec}" not found. Pass chrome, firefox, or an executable path.`);
  }
  if (process.env.CHROME_PATH || process.env.CHROME_BIN) {
    const bin = findChromeBin();
    if (bin) return { engine: 'chrome', bin };
  }
  if (process.env.FIREFOX_PATH || process.env.FIREFOX_BIN) {
    const bin = findFirefoxBin();
    if (bin) return { engine: 'firefox', bin };
  }
  const chrome = findChromeBin();
  if (chrome) return { engine: 'chrome', bin: chrome };
  const firefox = findFirefoxBin();
  if (firefox) return { engine: 'firefox', bin: firefox };
  throw new Error('No Chrome, Chromium, Edge, Brave or Firefox found. Set CHROME_PATH or FIREFOX_PATH.');
}

// ---------- Chrome (CDP) ----------
async function openChrome(bin, endpoint) {
  let proc, profile;
  const drop = () => {
    // Chrome's helpers outlive it for a moment and write to the profile, so end the whole group before deleting.
    if (proc?.pid) try { process.kill(-proc.pid, 'SIGKILL'); } catch { try { proc.kill('SIGKILL'); } catch {} }
    if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
  };
  const interrupted = () => { drop(); process.exit(130); };
  if (!endpoint) {
    profile = mkdtempSync(join(tmpdir(), 'unslop-'));
    const extraArgs = (process.env.UNSLOP_CHROME_ARGS || '').split(' ').filter(Boolean);
    const launch = (more = []) => new Promise((ok, fail) => {
      proc = spawn(bin, [
        '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
        // Without a screen Chrome reports no mouse, and styles inside @media (hover: hover) would never apply.
        '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
        '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows', ...extraArgs, ...more, 'about:blank',
      ], { stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
      let err = '';
      const timer = setTimeout(() => fail(new Error('Chrome did not start within 20s.\n' + err)), 20000);
      proc.stderr.on('data', (d) => {
        err += d;
        const m = err.match(/DevTools listening on (ws:\S+)/);
        if (m) { clearTimeout(timer); ok(m[1]); }
      });
      proc.on('error', fail);
      proc.on('exit', (code) => { clearTimeout(timer); fail(new Error(`Chrome exited with code ${code}.\n${err}`)); });
    });
    for (const s of ['SIGINT', 'SIGTERM']) process.once(s, interrupted);
    try { endpoint = await launch(); } catch (e) {
      if (process.platform === 'linux' && !extraArgs.includes('--no-sandbox')) endpoint = await launch(['--no-sandbox', '--disable-setuid-sandbox']);
      else throw e;
    }
  }
  const ws = new WebSocket(endpoint);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error('Could not connect to ' + endpoint)); });
  let id = 0;
  const waiting = new Map(), listeners = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.fail(new Error(`${w.method}: ${m.error.message}`)); else w?.ok(m.result);
    } else for (const fn of listeners.get(m.sessionId) || []) fn(m.method, m.params);
  };
  ws.onclose = () => { for (const w of waiting.values()) w.fail(new Error('Chrome closed the connection')); waiting.clear(); };
  // Chrome drops replies when a page is swapped mid-call, so every call has a deadline.
  const send = (method, params = {}, sessionId, limit = 20000) => new Promise((ok, fail) => {
    const key = ++id;
    const timer = setTimeout(() => { waiting.delete(key); fail(new Error(`${method} got no answer from Chrome in ${limit / 1000}s`)); }, limit);
    const done = (fn) => (value) => { clearTimeout(timer); fn(value); };
    waiting.set(key, { ok: done(ok), fail: done(fail), method });
    ws.send(JSON.stringify({ id: key, method, params, sessionId }));
  });
  return {
    engine: 'chrome',
    async tab() {
      // A tab behind another tab paints no frames, so Chrome reports no layout shifts for it. Give each its own window.
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      listeners.set(sessionId, []);
      const cdpSend = (method, params, limit) => send(method, params, sessionId, limit);
      const on = (fn) => listeners.get(sessionId).push(fn);
      let mainFrame;
      const tab = {
        async eval(expression) {
          const r = await cdpSend('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
          return r.result.value;
        },
        async resize(width, height, mobile = false) {
          await cdpSend('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
          if (mobile) await cdpSend('Emulation.setTouchEmulationEnabled', { enabled: true });
        },
        preload: (source) => cdpSend('Page.addScriptToEvaluateOnNewDocument', { source }),
        async navigate(url) {
          await cdpSend('Page.enable');
          const nav = await cdpSend('Page.navigate', { url });
          if (nav.errorText) throw new Error(`Could not open ${url}: ${nav.errorText}. Is the dev server running?`);
        },
        async prepare({ delay, onLoad, onStatus, onRequestStart, onRequestEnd, onError }) {
          on((method, p) => {
            if (method === 'Fetch.requestPaused') setTimeout(() => cdpSend('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}), delay);
            if (method === 'Network.requestWillBeSent' && !['EventSource', 'WebSocket', 'Ping'].includes(p.type) && (!mainFrame || p.frameId === mainFrame)) onRequestStart(p.requestId);
            if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') onRequestEnd(p.requestId);
            if (method === 'Network.responseReceived' && p.type === 'Document' && p.frameId === mainFrame) onStatus(p.response.status);
            if (method === 'Page.loadEventFired') onLoad();
            if (method === 'Page.javascriptDialogOpening') cdpSend('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
            if (method === 'Runtime.exceptionThrown') onError((p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'unknown').split('\n')[0]);
          });
          await Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable'].map((m) => cdpSend(m)));
          mainFrame = (await cdpSend('Page.getFrameTree')).frameTree.frame.id;
          await cdpSend('Network.setCacheDisabled', { cacheDisabled: true });
          if (delay) await cdpSend('Fetch.enable', { patterns: ['Image', 'XHR', 'Fetch'].map((resourceType) => ({ resourceType })) });
        },
        async screenshot({ format = 'png', quality, clip, beyond = false, limit = 20000 } = {}) {
          const params = { format };
          if (quality !== undefined) params.quality = quality;
          if (beyond) params.captureBeyondViewport = true;
          if (clip) params.clip = { ...clip, scale: 1 };
          return (await cdpSend('Page.captureScreenshot', params, limit)).data;
        },
        mouseMove: (x, y) => cdpSend('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }),
        async mouseClick(x, y) {
          await cdpSend('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
          for (const type of ['mousePressed', 'mouseReleased']) await cdpSend('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
        },
        async keyPress(key) {
          for (const type of ['keyDown', 'keyUp']) await cdpSend('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: KEYS[key] || 0 });
        },
        insertText: (text) => cdpSend('Input.insertText', { text }),
        close: () => { listeners.delete(sessionId); return send('Target.closeTarget', { targetId }).catch(() => {}); },
      };
      return tab;
    },
    async close() {
      if (proc) {
        const gone = new Promise((r) => proc.once('exit', r));
        await Promise.race([send('Browser.close').catch(() => {}), sleep(2000)]);
        await Promise.race([gone, sleep(3000)]);
        drop();
        for (const s of ['SIGINT', 'SIGTERM']) process.off(s, interrupted);
      }
      ws.close();
    },
  };
}

// ---------- Firefox (WebDriver BiDi) ----------
async function openFirefox(bin, endpoint) {
  let proc, profile;
  const drop = () => {
    if (proc?.pid) try { proc.kill('SIGKILL'); } catch {}
    if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
  };
  const interrupted = () => { drop(); process.exit(130); };
  if (!endpoint) {
    // Snap-packaged Firefox on Ubuntu cannot access /tmp; place the profile inside snap's cache when present.
    const snapCommon = process.platform === 'linux' ? join(homedir(), 'snap', 'firefox', 'common') : '';
    const base = snapCommon && existsSync(snapCommon) ? join(snapCommon, '.cache') : tmpdir();
    mkdirSync(base, { recursive: true });
    profile = mkdtempSync(join(base, 'unslop-ff-'));
    writeFileSync(join(profile, 'user.js'), [
      'user_pref("widget.gtk.overlay-scrollbars.enabled", false);',
      'user_pref("ui.useOverlayScrollbars", 0);',
      'user_pref("toolkit.telemetry.enabled", false);',
      'user_pref("datareporting.healthreport.uploadEnabled", false);',
      'user_pref("browser.startup.homepage_override.mstone", "ignore");',
      'user_pref("browser.shell.checkDefaultBrowser", false);',
      'user_pref("media.volume_scale", "0.0");',
    ].join('\n'));
    const extraArgs = (process.env.UNSLOP_FIREFOX_ARGS || '').split(' ').filter(Boolean);
    endpoint = await new Promise((ok, fail) => {
      proc = spawn(bin, ['--headless', '--remote-debugging-port', '0', '--profile', profile, '--no-remote', ...extraArgs], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      const timer = setTimeout(() => fail(new Error('Firefox did not start within 20s.\n' + out)), 20000);
      const onData = (d) => {
        out += d;
        const m = out.match(/WebDriver BiDi listening on (ws:\/\/\S+)/);
        if (m) { clearTimeout(timer); ok(m[1] + '/session'); }
      };
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
      proc.on('error', (e) => { clearTimeout(timer); fail(e); });
      proc.on('exit', (code) => { clearTimeout(timer); fail(new Error(`Firefox exited with code ${code}.\n${out}`)); });
    });
    proc.removeAllListeners('error');
    proc.on('error', () => {}); // Snap confinement can emit EACCES on kill after browser.close
    for (const s of ['SIGINT', 'SIGTERM']) process.once(s, interrupted);
  }
  const ws = new WebSocket(endpoint.endsWith('/session') ? endpoint : endpoint.replace(/\/$/, '') + '/session');
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error('Could not connect to ' + endpoint)); });
  let id = 0;
  const waiting = new Map(), listeners = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.type === 'error') w?.fail(new Error(`${w.method}: ${m.message || m.error}`)); else w?.ok(m.result);
    } else if (m.type === 'event') {
      const ctx = m.params?.context || m.params?.source?.context;
      for (const fn of listeners.get(ctx) || []) fn(m.method, m.params);
    }
  };
  ws.onclose = () => { for (const w of waiting.values()) w.fail(new Error('Firefox closed the connection')); waiting.clear(); };
  const send = (method, params = {}, limit = 20000) => new Promise((ok, fail) => {
    const key = ++id;
    const timer = setTimeout(() => { waiting.delete(key); fail(new Error(`${method} got no answer from Firefox in ${limit / 1000}s`)); }, limit);
    const done = (fn) => (value) => { clearTimeout(timer); fn(value); };
    waiting.set(key, { ok: done(ok), fail: done(fail), method });
    ws.send(JSON.stringify({ id: key, method, params }));
  });
  await send('session.new', { capabilities: {} });
  await send('session.subscribe', {
    events: ['browsingContext.load', 'browsingContext.userPromptOpened', 'network.beforeRequestSent', 'network.responseCompleted', 'network.fetchError', 'log.entryAdded'],
  });
  return {
    engine: 'firefox',
    async tab() {
      const { context } = await send('browsingContext.create', { type: 'window' });
      listeners.set(context, []);
      const on = (fn) => listeners.get(context).push(fn);
      const tab = {
        async eval(expression) {
          const r = await send('script.evaluate', {
            expression: `(async()=>{const __v=await (${expression});return __v===undefined?'__UNSLOP_UNDEF__':JSON.stringify(__v)})()`,
            target: { context }, awaitPromise: true, resultOwnership: 'none',
          });
          if (r.type === 'exception') throw new Error(r.exceptionDetails?.text || 'Script evaluation failed');
          const val = r.result?.value;
          return val === '__UNSLOP_UNDEF__' || val === undefined ? undefined : JSON.parse(val);
        },
        resize: (width, height) => send('browsingContext.setViewport', { context, viewport: { width, height }, devicePixelRatio: 1 }),
        preload: (source) => send('script.addPreloadScript', { functionDeclaration: `() => {\n${source}\n}`, contexts: [context] }),
        async navigate(url) {
          await send('browsingContext.navigate', { context, url, wait: 'none' });
        },
        async prepare({ delay, onLoad, onStatus, onRequestStart, onRequestEnd, onError, onNavError }) {
          on((method, p) => {
            if (method === 'browsingContext.userPromptOpened') send('browsingContext.handleUserPrompt', { context, accept: false }).catch(() => {});
            if (method === 'browsingContext.load') onLoad();
            if (method === 'network.beforeRequestSent') {
              const reqId = p.request?.request, dest = p.request?.destination ?? '', url = p.request?.url || '';
              if (p.isBlocked) {
                const hold = delay && (dest === 'image' || dest === '') && !/\/favicon\.ico($|\?)/i.test(url);
                if (hold) setTimeout(() => send('network.continueRequest', { request: reqId }).catch(() => {}), delay);
                else send('network.continueRequest', { request: reqId }).catch(() => {});
              }
              if (reqId) onRequestStart(reqId);
            }
            if (method === 'network.responseCompleted') {
              if (p.request?.request) onRequestEnd(p.request.request);
              if (p.request?.destination === 'document' && p.response?.status) onStatus(p.response.status);
            }
            if (method === 'network.fetchError') {
              if (p.request?.request) onRequestEnd(p.request.request);
              if (p.request?.destination === 'document' && p.errorText) onNavError?.(p.errorText);
            }
            if (method === 'log.entryAdded' && p.type === 'javascript' && p.level === 'error') onError((p.text || 'unknown').split('\n')[0]);
          });
          await send('network.setCacheBehavior', { cacheBehavior: 'bypass', contexts: [context] });
          if (delay) await send('network.addIntercept', { phases: ['beforeRequestSent'], contexts: [context] });
        },
        async screenshot({ format = 'png', quality, clip, beyond = false, limit = 20000 } = {}) {
          const params = { context, origin: beyond ? 'document' : 'viewport', format: format === 'jpeg' ? { type: 'image/jpeg', quality: (quality ?? 60) / 100 } : { type: 'image/png' } };
          if (clip) params.clip = { type: 'box', x: clip.x, y: clip.y, width: clip.width, height: clip.height };
          return (await send('browsingContext.captureScreenshot', params, limit)).data;
        },
        mouseMove: (x, y) => send('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport' }] }] }),
        mouseClick: (x, y) => send('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: Math.round(x), y: Math.round(y), origin: 'viewport' }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] }),
        keyPress(key) {
          const value = BIDI_KEYS[key] || key;
          return send('input.performActions', { context, actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }] });
        },
        insertText(text) {
          const actions = [...text].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]);
          return actions.length ? send('input.performActions', { context, actions: [{ type: 'key', id: 'keyboard', actions }] }) : Promise.resolve();
        },
        close: () => { listeners.delete(context); return send('browsingContext.close', { context }).catch(() => {}); },
      };
      return tab;
    },
    async close() {
      if (proc) {
        const gone = new Promise((r) => proc.once('exit', r));
        await Promise.race([send('browser.close').catch(() => {}), sleep(2000)]);
        await Promise.race([gone, sleep(3000)]);
        drop();
        for (const s of ['SIGINT', 'SIGTERM']) process.off(s, interrupted);
      }
      ws.close();
    },
  };
}

export async function openBrowser(cdpOrOpt) {
  const opt = typeof cdpOrOpt === 'string' ? { cdp: cdpOrOpt } : (cdpOrOpt || {});
  if (opt.cdp) {
    if (/^wss?:/i.test(opt.cdp)) {
      if (/\/session\/?$/i.test(opt.cdp) || /^firefox$/i.test(opt.browser || '')) return openFirefox(null, opt.cdp);
      return openChrome(null, opt.cdp);
    }
    try {
      const res = await fetch(new URL('/json/version', opt.cdp));
      if (res.ok) {
        const json = await res.json();
        if (json.webSocketDebuggerUrl) return openChrome(null, json.webSocketDebuggerUrl);
      }
    } catch {}
    const wsUrl = opt.cdp.replace(/^http/i, 'ws').replace(/\/$/, '') + '/session';
    return openFirefox(null, wsUrl);
  }
  const { engine, bin } = findBrowser(opt.browser);
  return engine === 'firefox' ? openFirefox(bin) : openChrome(bin);
}

// ---------- Static server, so local files behave like a site ----------
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff' };
export async function serve(root) {
  root = resolve(root);
  const server = createServer((req, res) => {
    let file;
    try { file = resolve(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname))); } catch { res.writeHead(400).end(); return; }
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream' }).end(readFileSync(file));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

// ---------- Scan ----------
async function act(tab, steps) {
  for (const step of (steps || '').split(';').map((s) => s.trim()).filter(Boolean)) {
    const [, verb, arg] = step.match(/^(\w+):([\s\S]*)$/) || [];
    if (verb === 'wait') { await sleep(+arg); continue; }
    if (verb === 'press') { await tab.keyPress(arg); await sleep(300); continue; }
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
    tab.mouse = at;
    if (verb === 'hover') await tab.mouseMove(at.x, at.y);
    else await tab.mouseClick(at.x, at.y);
    if (verb === 'type') await tab.insertText(arg.slice(cut + 1));
    await sleep(450);
  }
}

// Rule 25: move the real mouse onto a row and compare what the row looks like before and after.
async function hoverChange(tab, i) {
  const look = `(()=>{const row=document.querySelector('[data-unslop-hover="${i}"]');if(!row)return null;const all=[row,...row.querySelectorAll('*')];
    const get=(p)=>all.flatMap(e=>[null,'::before','::after'].map(x=>{const s=getComputedStyle(e,x);return p.map(k=>s[k]).join()})).join('|');
    return {fill:get(['backgroundColor','backgroundImage','boxShadow','borderTopColor','outlineColor','outlineStyle','opacity','transform']),text:get(['color','textDecorationLine'])}})()`;
  const at = await tab.eval(`(()=>{const e=document.querySelector('[data-unslop-hover="${i}"]');window.__unslopKeep=[];for(let p=e.parentElement;p;p=p.parentElement)__unslopKeep.push([p,p.scrollLeft,p.scrollTop]);e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect(),h=(e.querySelector('h1,h2,h3,h4,h5,b,strong,a[href]')||e).getBoundingClientRect(),spots=[{x:h.x+Math.min(h.width/2,40),y:h.y+h.height/2}];for(const f of [.5,.3,.7,.1,.9])for(const g of [.5,.3,.7])spots.push({x:r.x+r.width*f,y:r.y+r.height*g});return spots.find(({x,y})=>{const t=document.elementFromPoint(x,y);return t&&e.contains(t)&&(t.closest('a[href],button,[role="button"],[role="link"],[onclick]')||getComputedStyle(t).cursor==='pointer')})})()`);
  if (!at) return 'fill'; // something covers the row, so it cannot be tested
  await tab.mouseMove(1, 1);
  await sleep(250);
  const before = await tab.eval(look);
  await tab.mouseMove(at.x, at.y);
  await sleep(350);
  const after = await tab.eval(look);
  await tab.mouseMove(1, 1);
  await tab.eval(`(()=>{document.querySelector('[data-unslop-hover="${i}"]')?.removeAttribute('data-unslop-hover');for(const [p,left,top] of __unslopKeep)p.scrollTo({left,top,behavior:'instant'})})()`);
  if (!before || !after) return 'fill';
  return before.fill !== after.fill ? 'fill' : before.text !== after.text ? 'text' : 'none';
}

const TILE = 1800;

// To photograph a tall page, make the window as tall as the page. Capturing past the window drops scrollbars
// and redraws the whole page for each tile, so it is the fallback for vh-sized or scrolled pages.
async function stretch(tab, width, height, tall) {
  const layout = `(()=>{const o=[];for(const e of document.body.querySelectorAll('*'))if(e.offsetParent&&(e.offsetTop||e.offsetHeight))o.push(e.offsetTop+','+e.offsetHeight);return scrollY+'|'+o.join()})()`;
  if (tall <= height) return false;
  const before = await tab.eval(layout);
  if (!before.startsWith('0|')) return true;
  await tab.resize(width, tall, width < 700);
  await sleep(150);
  if (await tab.eval(layout) === before) return false;
  await tab.resize(width, height, width < 700);
  await sleep(150);
  return true;
}

async function shoot(tab, dir, stem, width, height, beyond) {
  const files = [];
  for (let y = 0, i = 1; y < Math.min(height, TILE * 8); y += TILE, i++) {
    const data = await tab.screenshot({ format: 'png', beyond, clip: { x: 0, y, width, height: Math.min(TILE, height - y) } });
    const file = `${stem}${height > TILE ? '-' + i : ''}.png`;
    writeFileSync(join(dir, file), Buffer.from(data, 'base64'));
    files.push(file);
  }
  return files;
}

// Draw the findings on the clean photographs. The page itself is left alone.
async function mark(browser, dir, clean, width, findings) {
  const tab = await browser.tab(), files = [];
  try {
    await tab.resize(width, TILE, false);
    for (const [n, file] of clean.entries()) {
      const spot = (f) => f.boxes[0] && [f.boxes[0].x, f.boxes[0].y, f.boxes[0].w].join();
      const ids = (f) => findings.filter((o) => spot(o) === spot(f)).map((o) => o.id).join(' '); // two findings, one element
      const boxes = findings.flatMap((f) => f.boxes.map((b, i) => {
        const tag = i ? '' : `<span style="position:absolute;right:0;top:${b.y < 9 ? 0 : -9}px;font:700 12px/16px system-ui;padding:0 5px;color:#fff;background:#e6007a">${ids(f)}</span>`;
        return `<div style="position:absolute;box-sizing:border-box;border:2px ${f.confidence === 'high' ? 'solid' : 'dashed'} #e6007a;left:${b.x - 2}px;top:${b.y - 2 - n * TILE}px;width:${b.w + 4}px;height:${b.h + 4}px">${tag}</div>`;
      })).join('');
      const html = `<body style="margin:0;overflow:hidden"><img style="display:block" src="data:image/png;base64,${readFileSync(join(dir, file)).toString('base64')}">${boxes}`;
      const height = await tab.eval(`(async()=>{document.documentElement.innerHTML=${JSON.stringify(html)};const i=document.images[0];await i.decode();return i.naturalHeight})()`);
      const data = await tab.screenshot({ format: 'png', clip: { x: 0, y: 0, width, height } });
      files.push(file.replace('-clean', '-marked'));
      writeFileSync(join(dir, files.at(-1)), Buffer.from(data, 'base64'));
    }
  } finally { await tab.close(); }
  return files;
}

// Lay images out in a grid and photograph the result, so no image library is needed.
async function sheet(browser, cells, file, cellWidth, columns) {
  const tab = await browser.tab();
  try {
    const width = columns * (cellWidth + 16) + 16;
    await tab.resize(width, 600, false);
    const html = `<body style="margin:16px;background:#888;display:grid;grid-template-columns:repeat(${columns},${cellWidth}px);gap:16px;align-items:start;font:600 15px system-ui">${cells.map((c) => `<figure style="margin:0;background:#fff"><figcaption style="padding:6px 8px">${c.label.replace(/</g, '&lt;')}</figcaption><div style="position:relative"><img style="display:block;width:100%" src="${c.src}">${(c.lines || []).map((x) => `<i style="position:absolute;top:0;bottom:0;left:${x}px;border-left:1px dashed #e6007a"></i>`).join('')}</div></figure>`).join('')}`;
    await tab.eval(`(async()=>{document.documentElement.innerHTML=${JSON.stringify(html)};await Promise.all([...document.images].map(i=>i.decode().catch(()=>{})))})()`);
    const height = await tab.eval('document.documentElement.scrollHeight');
    const data = await tab.screenshot({ format: 'png', beyond: true, clip: { x: 0, y: 0, width, height } });
    writeFileSync(file, Buffer.from(data, 'base64'));
  } finally { await tab.close(); }
}

export async function scanView(browser, url, { width, height, dir, delay = 900, steps }) {
  const tab = await browser.tab(), stem = `${width}x${height}`, notes = [];
  try {
    const pending = new Map();
    // Workers and cross-origin frames finish in another process and never report back, so silence counts as done.
    const busy = () => [...pending.values()].some((t) => Date.now() - t < delay + 5000);
    let loaded = false, status = 0, navError = '', lastNet = Date.now();
    await tab.prepare({
      delay,
      onLoad: () => { loaded = true; },
      onStatus: (s) => { status = s; },
      onRequestStart: (reqId) => { pending.set(reqId, Date.now()); lastNet = Date.now(); },
      onRequestEnd: (reqId) => { pending.delete(reqId); lastNet = Date.now(); },
      onError: (msg) => { notes.push(`Page error: ${msg}`); },
      onNavError: (err) => { navError = err; },
    });
    await tab.resize(width, height, width < 700);
    await tab.preload(DETECT + '\nif (window === top) __unslopWatch();');

    // Film an action until the page settles: no requests, no skeleton or spinner, no recent change of loading state.
    const quiet = Math.max(700, delay + 300);
    const record = async (action) => {
      const start = Date.now(), frames = [];
      lastNet = start;
      let filming = true, settled = false;
      const film = (async () => {
        while (filming && dir) {
          const at = Date.now() - start;
          const data = await tab.screenshot({ format: 'jpeg', quality: 60, limit: 1000 }).catch(() => null);
          if (data && data !== frames.at(-1)?.data) frames.push({ at, data });
          await sleep(90);
        }
      })();
      try {
        await action();
        const from = Date.now();
        const calm = () => tab.eval(`(()=>{const p=window.__unslopLog?.phases.at(-1);return !p||(!/skeleton|spinner/.test(p.kind)&&Date.now()-p.at>${quiet})})()`).catch(() => false);
        while (!settled && Date.now() - from < 15000) {
          if (navError) throw new Error(`Could not open ${url}: ${navError}. Is the dev server running?`);
          await sleep(60);
          settled = loaded && !busy() && Date.now() - lastNet > quiet && await calm();
        }
      } finally { filming = false; await film; }
      if (!settled) notes.push('The page was still loading after 15s, so the capture may be incomplete.');
      const log = (await tab.eval('window.__unslopStop && __unslopStop()')) || { shifts: [], phases: [] };
      for (const x of [...log.shifts, ...log.phases]) x.at = Math.max(0, x.at - start);
      return { log, frames };
    };

    let { log, frames } = await record(() => tab.navigate(url));
    if (status >= 400) notes.push(`The page answered with HTTP ${status}.`);
    const landed = await tab.eval('location.href');
    if (landed.split('#')[0] !== new URL(url).href.split('#')[0]) notes.push(`Redirected to ${landed}. Check this is the page you meant, not a sign-in screen.`);

    // With steps, the strip and rules 7 and 10 cover what happens after them instead of the first load.
    if (steps) {
      await tab.eval('window.__unslopRestart && __unslopRestart()');
      ({ log, frames } = await record(() => act(tab, steps)));
    }
    // Wake lazy content, then return to the top.
    if (!steps) await tab.eval(`(async()=>{for(let y=0;y<Math.min(document.documentElement.scrollHeight,12000);y+=innerHeight){scrollTo({top:y,behavior:'instant'});await new Promise(r=>setTimeout(r,60))}scrollTo({top:0,behavior:'instant'})})()`);
    if (!steps) for (const t = Date.now(); busy() && Date.now() - t < 4000;) await sleep(60);

    // A full-page photograph drops the page's own scrollbar, which moves centered content. Drop it before measuring too.
    await tab.eval(`(()=>{const s=document.createElement('style');s.id='__unslop_bar';s.textContent='html{scrollbar-width:none!important}html::-webkit-scrollbar{display:none!important}';document.head.append(s)})()`);
    const found = await tab.eval('__unslopDetect()');
    if (width >= 700) for (const [i, target] of found.hover.entries()) {
      const change = await hoverChange(tab, i);
      if (change !== 'fill') found.findings.push({ rule: 25, confidence: change === 'none' ? 'high' : 'review', message: change === 'none' ? 'Rows can be clicked but nothing changes under the mouse' : 'Under the mouse only the text changes, not the row', selector: target.selector, text: '', count: 1, boxes: [target.box] });
    }
    if (tab.mouse && found.hover.length) await tab.mouseMove(tab.mouse.x, tab.mouse.y).then(() => sleep(250)); // back to where the steps left it
    if (found.wrapped.length) notes.push(`Short labels break onto a second line at this size: ${[...new Set(found.wrapped)].slice(0, 5).map((t) => `"${t}"`).join(', ')}.`);
    if (found.scroller) notes.push(`"${found.scroller.selector}" scrolls inside the page and hides ${found.scroller.hidden}px. Scan again with --viewport ${width}x${height + found.scroller.hidden} to see all of it.`);

    // Rule 7: what moved. Moves right after a click are expected. On a first load nothing was clicked, so Chrome's
    // "recent input" flag is ignored: it is also set just after a mobile viewport settles and would hide real jumps.
    const jump = (m) => ({ x: m.to.x - m.from.x, y: m.to.y - m.from.y });
    const real = (l) => l.moved.filter((m) => m.from.h && m.to.h);
    // Rule 15: a scrollbar that appears pushes things sideways by its own width (half of it when centered), never up or down.
    const bar = Math.max(6, found.barWidth);
    const byBar = (l) => real(l).length > 0 && real(l).every((m) => jump(m).y === 0 && [bar, Math.floor(bar / 2), Math.ceil(bar / 2)].includes(Math.abs(jump(m).x)));
    const pushed = log.shifts.filter(byBar);
    if (pushed.length && width >= 700) {
      const m = real(pushed[0])[0];
      found.findings.push({ rule: 15, confidence: 'high', message: `"${m.text || m.el}" moved ${Math.abs(jump(m).x)}px sideways at ${pushed[0].at}ms, the way a scrollbar pushes content when it appears`, selector: m.el, text: '', count: pushed.length, boxes: [m.to] });
    }
    const shifts = log.shifts.filter((l) => !byBar(l) && !(steps && l.afterInput));
    const cls = shifts.reduce((n, l) => n + l.score, 0);
    const jumped = shifts.some((l) => real(l).some((m) => Math.abs(jump(m).y) >= 8));
    if (cls > 0.01 || jumped) {
      const worst = shifts.flatMap((l) => real(l).map((m) => ({ ...m, at: l.at }))).filter((m) => jump(m).x || jump(m).y)
        .sort((a, b) => b.interactive - a.interactive || Math.abs(jump(b).y) - Math.abs(jump(a).y))[0];
      const how = worst && (jump(worst).y ? `${Math.abs(jump(worst).y)}px ${jump(worst).y < 0 ? 'up' : 'down'}` : `${Math.abs(jump(worst).x)}px sideways`);
      found.findings.push({ rule: 7, confidence: 'high', message: `Layout moved while loading (score ${cls.toFixed(3)})${worst ? `. "${worst.text || worst.el}" jumped ${how} at ${worst.at}ms` : ''}`, selector: worst?.el || '', text: '', count: shifts.length, boxes: worst ? [worst.to] : [] });
    }
    // Rule 10: more than one loading look, or an empty message before the data arrives.
    const waiting = log.phases.filter((p) => p.kind === 'skeleton' || p.kind === 'spinner');
    const last = log.phases.at(-1);
    const falseEmpty = log.phases.some((p) => p.kind === 'empty' && p !== last);
    if (waiting.length > 1 || falseEmpty) {
      const story = log.phases.filter((p) => p.kind !== 'blank').map((p) => p.kind + (p.detail ? ` (${p.detail})` : '')).join(' → ');
      found.findings.push({ rule: 10, confidence: 'high', message: `${waiting.length} loading looks${falseEmpty ? ' and an empty message before the data' : ''}: ${story}`, selector: '', text: '', count: waiting.length, boxes: [] });
    } else if (waiting.length === 1) {
      found.findings.push({ rule: 10, confidence: 'review', message: 'One loading look. Compare it with the loaded page in the load strip: same rows, same positions?', selector: '', text: '', count: 1, boxes: [] });
    }
    found.findings.sort((a, b) => a.rule - b.rule || (a.confidence > b.confidence ? 1 : -1));
    const counts = {};
    for (const f of found.findings) f.id = `${f.rule}${String.fromCharCode(97 + ((counts[f.rule] = (counts[f.rule] ?? -1) + 1) % 26))}`;

    const files = {};
    if (dir) {
      mkdirSync(dir, { recursive: true });
      const tall = Math.max(height, found.metrics.height);
      const beyond = await stretch(tab, width, height, Math.min(tall, TILE * 8));
      // Everything is measured, so stop animation loops. They would redraw the page for every tile.
      await tab.eval(`(()=>{window.requestAnimationFrame=()=>0;for(const a of document.getAnimations())a.pause()})()`);
      files.clean = await shoot(tab, dir, `${stem}-clean`, width, tall, beyond);
      if (tall > TILE * 8) notes.push(`Screenshots stop at ${TILE * 8}px; the page is ${tall}px tall.`);
      files.marked = await mark(browser, dir, files.clean, width, found.findings);
      // Keep frames where the loading look changed, then fill in evenly.
      const pick = new Set([0, frames.length - 1]);
      for (const p of log.phases) { const i = frames.findIndex((f) => f.at >= p.at + 40); if (i >= 0) pick.add(i); }
      for (const s of shifts.slice(0, 4)) { const i = frames.findIndex((f) => f.at >= s.at); if (i > 0) { pick.add(i - 1); pick.add(i); } }
      for (let i = 0; pick.size < Math.min(8, frames.length); i++) pick.add(Math.floor((i * frames.length) / 8) % frames.length || i % frames.length);
      const strip = [...pick].filter((i) => frames[i]).sort((a, b) => a - b).slice(0, 12).map((i) => ({ label: `${frames[i].at} ms`, src: 'data:image/jpeg;base64,' + frames[i].data }));
      if (strip.length) {
        files.load = [`${stem}-load.png`];
        await sheet(browser, strip, join(dir, files.load[0]), width < 700 ? 300 : 520, width < 700 ? 6 : 4);
      }
    }
    return { viewport: stem, notes, files, ...found, metrics: { ...found.metrics, fontSizes: found.fontSizes.length, layoutShift: +cls.toFixed(3), loadingLooks: waiting.length }, phases: log.phases.map(({ blocks, ...p }) => p) };
  } finally { await tab.close(); }
}

function markdown(report) {
  const out = [`# Unslop scan`, ``, `Page: ${report.target}`, report.steps ? `Steps: ${report.steps}` : '', `Solid box = measured. Dashed box = needs your judgement. Rules 2, 4, 5, 9, 19 and 21 always need your eyes as well.`];
  for (const v of report.views) {
    out.push(``, `## ${v.viewport}`, ``, ...Object.entries(v.files).map(([k, f]) => `- ${k}: ${f.join(', ')}`), ...v.notes.map((n) => `- Note: ${n}`));
    out.push(`- ${v.metrics.words} words, ${v.metrics.controls} controls, ${v.metrics.fontSizes} font sizes, ${v.metrics.height}px tall, layout shift ${v.metrics.layoutShift}`);
    out.push(`- Loading: ${v.phases.map((p) => `${p.at}ms ${p.kind}`).join(' → ') || 'nothing recorded'}`, ``);
    for (const [n, title] of Object.entries(RULES)) {
      const f = v.findings.filter((x) => x.rule === +n);
      if (f.length) out.push(`### #${n} ${title}`, ...f.map((x) => `- [${x.id}] ${x.confidence}: ${x.message}${x.count > 1 && x.boxes.length > 1 ? ` (${x.count})` : ''}${x.selector ? ` · \`${x.selector}\`` : ''}${x.text ? ` · "${x.text}"` : ''}`), ``);
    }
  }
  const c = report.views[0].copy;
  out.push(`## Copy to read on its own`, ``, `- Headings: ${c.headings.join(' | ') || 'none'}`, `- Buttons: ${c.buttons.join(' | ') || 'none'}`, `- Row titles: ${c.rowTitles.join(' | ') || 'none'}`);
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

// A local file or folder is served over HTTP so it behaves like a site.
async function locate(target, opt) {
  let site, url = target;
  if (!/^https?:/i.test(target)) {
    let file = resolve(target), query = '';
    if (!existsSync(file)) { const cut = target.search(/[?#]/); if (cut > 0) { query = target.slice(cut); file = resolve(target.slice(0, cut)); } }
    if (!existsSync(file)) throw new Error(`No such file or folder: ${target}. For a running app, pass its full URL (http://localhost:3000).`);
    const root = resolve(opt.root || (statSync(file).isDirectory() ? file : dirname(file)));
    site = await serve(root);
    url = new URL(pathToFileURL(file).href.slice(pathToFileURL(root).href.length).replace(/^\//, '') + query, site.url + '/').href;
  }
  return { site, url };
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
const sizes = (list) => {
  const views = list.split(',').map((v) => v.trim().split('x').map(Number));
  if (views.some(([w, h]) => !(w > 0 && h > 0))) throw new Error('--viewport looks like 1440x900,390x844');
  return views;
};

export async function scan(target, opt = {}) {
  const views = sizes(opt.viewport || '1440x900,390x844');
  const { site, url } = await locate(target, opt);
  const dir = resolve(opt.out || join('.unslop', stamp()));
  let browser;
  try {
    browser = await openBrowser({ cdp: opt.cdp, browser: typeof opt.browser === 'string' ? opt.browser : undefined });
    const results = await Promise.all(views.map(([width, height]) => scanView(browser, url, { width, height, dir, delay: opt.delay === undefined ? 900 : +opt.delay, steps: opt.do })));
    const report = { target, steps: opt.do || '', views: results };
    if (!opt.out) writeFileSync(join(dirname(dir), '.gitignore'), '*\n');
    writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2));
    const md = markdown(report);
    writeFileSync(join(dir, 'report.md'), md);
    return { dir, report, md };
  } finally { await browser?.close(); site?.close(); }
}

// Rule 29, and a second look at 17: photograph several pages and compare what should be the same on all of them.
export async function pages(targets, opt = {}) {
  const [[width, height]] = sizes(opt.viewport || '1440x900');
  const dir = resolve(opt.out || join('.unslop', `pages-${stamp()}`));
  mkdirSync(dir, { recursive: true });
  if (!opt.out) writeFileSync(join(dirname(dir), '.gitignore'), '*\n');
  const shared = opt.browser && typeof opt.browser === 'object' ? opt.browser : null;
  const sites = [], browser = shared || await openBrowser({ cdp: opt.cdp, browser: typeof opt.browser === 'string' ? opt.browser : undefined });
  try {
    let entries = targets.map((t) => ({ target: t, name: '' }));
    if (opt.tabs && targets.length === 1) {
      const { site, url } = await locate(targets[0], opt);
      if (site) sites.push(site);
      const probe = await browser.tab();
      try {
        await probe.resize(width, height, width < 700);
        await probe.navigate(url);
        await sleep(800);
        const found = await probe.eval(`[...document.querySelectorAll(${JSON.stringify(opt.tabs)})].filter(e=>e.getClientRects().length).map((e,i)=>({i,label:(e.innerText||e.getAttribute('aria-label')||'').trim()||'Tab '+(i+1)}))`);
        if (!found.length) throw new Error(`--tabs "${opt.tabs}" matched nothing on ${targets[0]}`);
        entries = found.map(({ i, label }) => ({ target: `${url} | nth:${opt.tabs}=${i}`, name: label }));
      } finally { await probe.close(); }
    }
    const rows = await Promise.all(entries.map(async ({ target, name }, i) => {
      const [address, steps] = target.split(/\s+\|\s+/);
      const { site, url } = await locate(address, opt);
      if (site) sites.push(site);
      const sub = join(dir, String(i + 1).padStart(2, '0'));
      const v = await scanView(browser, url, { width, height, dir: sub, delay: opt.delay === undefined ? 0 : +opt.delay, steps });
      return { target, name, v, shot: join(sub, v.files.clean[0]) };
    }));
    const cols = rows.map((r) => r.v.column).filter(Boolean);
    if (!cols.length) throw new Error('Found no text on these pages');
    // The column most pages use. When no two agree, the first page is the one to follow.
    const near = (a, b) => Math.abs(a.left - b.left) <= 1 && Math.abs(a.right - b.right) <= 1;
    const votes = (c) => cols.filter((o) => near(o, c)).length;
    const line = cols.reduce((best, c) => (votes(c) > votes(best) ? c : best)), agreed = votes(line) > 1;
    const label = (r) => { if (r.name) return r.name; const [address, steps] = r.target.split(/\s+\|\s+/); return (/^https?:/i.test(address) ? address.replace(/^https?:\/\/[^/]+(?=\/.)/i, '') : basename(address)) + (steps ? ` › ${steps}` : ''); };
    const out = [`# Same width on every page? (${width}px window)`, '', '| Page | Content from | to | Width | Font sizes | |', '|---|---|---|---|---|---|'];
    let off = 0;
    for (const row of rows) {
      const { v } = row, c = v.column;
      if (!c) { out.push(`| ${label(row)} | no text found | | | | |`); continue; }
      const bad = !near(c, line);
      if (bad) off++;
      out.push(`| ${label(row)} | ${c.left} | ${c.right} | ${c.right - c.left} | ${v.fontSizes.join(', ')} | ${bad ? `differs (\`${c.selector}\`)` : agreed ? 'same' : 'compared with this one'} |`);
    }
    out.push('', off ? `#29 high: ${agreed ? `${off} of ${rows.length} pages do not share the ${line.right - line.left}px column.` : 'No two pages share a column.'}` : `All ${rows.length} pages share one column.`);
    const file = join(dir, 'pages.png');
    const cell = Math.min(width, 640), scale = cell / width;
    await sheet(browser, rows.map((r) => ({ label: r.name || r.v.column?.title || r.target, src: 'data:image/png;base64,' + readFileSync(r.shot).toString('base64'), lines: [line.left * scale, line.right * scale - 1] })), file, cell, Math.min(3, rows.length));
    out.push('', `Side by side, with ${agreed ? 'the shared column' : "the first page's column"} as dashed lines: ${file}`, `Full captures: ${dir}`);
    return { off, md: out.join('\n'), rows };
  } finally { if (!shared) await browser.close(); for (const site of sites) site.close(); }
}

export async function compare(before, after, opt = {}) {
  const [a, b] = [before, after].map((d) => JSON.parse(readFileSync(join(d, 'report.json'), 'utf8')));
  const out = [], browser = await openBrowser({ cdp: opt.cdp, browser: typeof opt.browser === 'string' ? opt.browser : undefined });
  try {
    for (const v of b.views) {
      const old = a.views.find((x) => x.viewport === v.viewport);
      if (!old) { out.push(`${v.viewport}: no matching scan in ${before}`); continue; }
      out.push(`## ${v.viewport}`, '', '| | Before | After |', '|---|---|---|');
      for (const [k, label] of Object.entries({ words: 'Words', controls: 'Controls', fontSizes: 'Font sizes', height: 'Height (px)', layoutShift: 'Layout shift', loadingLooks: 'Loading looks' })) out.push(`| ${label} | ${old.metrics[k] ?? '-'} | ${v.metrics[k] ?? '-'} |`);
      for (const [n, title] of Object.entries(RULES)) {
        const say = (x) => ['high', 'review'].map((c) => [x.findings.filter((f) => f.rule === +n && f.confidence === c).length, c]).filter(([k]) => k).map(([k, c]) => `${k} ${c}`).join(', ') || '0';
        if (say(old) !== '0' || say(v) !== '0') out.push(`| #${n} ${title} | ${say(old)} | ${say(v)} |`);
      }
      const img = (d, f) => 'data:image/png;base64,' + readFileSync(join(d, f)).toString('base64');
      const file = join(after, `${v.viewport}-compare.png`), w = +v.viewport.split('x')[0];
      await sheet(browser, [{ label: 'Before', src: img(before, old.files.clean[0]) }, { label: 'After', src: img(after, v.files.clean[0]) }], file, Math.min(w, 900), 2);
      out.push('', `Side by side: ${file}`, '');
    }
  } finally { await browser.close(); }
  return out.join('\n');
}

// ---------- Command line ----------
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = {}, args = [];
  try {
    for (let i = 0; i < rest.length; i++) {
      if (!rest[i].startsWith('--')) { args.push(rest[i]); continue; }
      const key = rest[i].slice(2);
      if (!['out', 'viewport', 'delay', 'do', 'tabs', 'root', 'browser', 'cdp'].includes(key) || rest[i + 1] === undefined) throw new Error(`Unknown or incomplete option --${key}\n\n${HELP}`);
      opt[key] = rest[++i];
    }
    if (typeof WebSocket === 'undefined') throw new Error(`Node 22 or newer is required (this is ${process.version}).`);
    if (cmd === 'scan' && args.length === 1) {
      const { dir, report } = await scan(args[0], opt);
      // Only a summary here: the pictures should be looked at before the findings are read.
      for (const v of report.views) {
        const rules = {};
        for (const f of v.findings) (rules[f.rule] ??= []).push(f.confidence);
        const list = (level) => Object.entries(rules).filter(([, c]) => c.includes('high') === (level === 'high')).map(([r]) => '#' + r).join(' ') || 'none';
        console.log(`${v.viewport}  measured: ${list('high')}  |  needs judgement: ${list('review')}`);
        for (const n of v.notes) console.log(`  note: ${n}`);
        console.log(`  ${Object.values(v.files).flat().join('  ')}`);
      }
      console.log(`\nLook at the clean pictures first, then read ${join(dir, 'report.md')}`);
    } else if (cmd === 'pages' && (args.length > 1 || (args.length === 1 && opt.tabs))) console.log((await pages(args, opt)).md);
    else if (cmd === 'compare' && args.length === 2) console.log(await compare(...args, opt));
    else { console.log(HELP); process.exitCode = cmd && cmd !== 'help' && cmd !== '--help' ? 1 : 0; }
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
