// 두글 E2E 공용 하네스 — 실제 편집기 화면(헤드리스 Chrome)을 진짜 입력(마우스·키보드·파일)으로 몬다.
//
//   const studio = await startStudio({ port: 7721 });
//   const browser = await launchBrowser();
//   const ed = await openEditor(browser, studio.url);
//   await ed.openDocument('D:/…/sample.hwp');
//   await ed.alive('그림 넣은 뒤');          // 화면이 멈췄으면 던진다
//   await browser.close(); await studio.stop();
//
// 에이전트(hub)까지 필요한 시험은 doogle-agent/eval/lib/session.mjs 의 openSession 을 쓴다.
// 이 파일은 여러 영역이 같이 쓴다 — 기존 export 의 동작은 바꾸지 말고, 영역 전용 도우미는 각 영역 폴더에 둔다.
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const STUDIO_DIR = path.resolve(here, '..', '..');
export const REPO_ROOT = path.resolve(STUDIO_DIR, '..');
export const E2E_DIR = path.resolve(here, '..');
export const PUBLIC_SAMPLES = path.join(STUDIO_DIR, 'public', 'samples');

const require = createRequire(path.join(STUDIO_DIR, 'package.json'));

const CHROME_CANDIDATES = [
  process.env.DOOGLE_E2E_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

function httpOk(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { res.resume(); resolve(res.statusCode !== undefined && res.statusCode < 500); });
    req.on('error', () => resolve(false));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve(false); });
  });
}

/** 조건이 참이 될 때까지 기다린다. 끝내 안 되면 `what` 으로 던진다. */
export async function waitFor(fn, timeoutMs, what, stepMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > deadline) throw new Error(`시간 초과(${timeoutMs}ms): ${what}`);
    await sleep(stepMs);
  }
}

/**
 * 감시·HMR 을 끈 개발 서버를 지정한 포트에 새로 띄운다. 포트가 이미 쓰이면 던진다(영역마다 포트가 다르다).
 * @returns {Promise<{url: string, stop: () => Promise<void>}>}
 */
export async function startStudio({ port, log = () => {} }) {
  if (!port) throw new Error('startStudio: port 가 필요합니다');
  const url = `http://127.0.0.1:${port}`;
  if (await httpOk(`${url}/doogle.html`)) throw new Error(`${port} 포트에 이미 서버가 있습니다 — 지난 실행이 남았으면 그 프로세스를 끝내세요`);
  const viteBin = path.join(STUDIO_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(process.execPath, [viteBin, '--config', path.join(E2E_DIR, 'vite.e2e.config.mjs'), '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: STUDIO_DIR, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let tail = '';
  const keep = (d) => { tail = (tail + String(d)).slice(-4000); };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill();
    await new Promise((r) => { child.once('exit', r); setTimeout(r, 3000); });
  };
  process.once('exit', () => { try { child.kill(); } catch { /* 이미 끝남 */ } });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Vite 가 종료했습니다 (${child.exitCode}): ${tail}`);
    if (await httpOk(`${url}/doogle.html`)) { log(`studio: ${url}`); return { url, stop }; }
    await sleep(300);
  }
  await stop();
  throw new Error(`Vite 가 ${port} 포트에서 뜨지 않았습니다: ${tail}`);
}

export async function launchBrowser({ headless = true, width = 1600, height = 1000 } = {}) {
  let executablePath = null;
  for (const c of CHROME_CANDIDATES) if (await exists(c)) { executablePath = c; break; }
  if (!executablePath) throw new Error('Chrome 을 찾지 못했습니다 — DOOGLE_E2E_CHROME 에 실행 파일 경로를 주세요');
  const puppeteer = require('puppeteer-core');
  return puppeteer.launch({
    executablePath,
    headless,
    args: ['--no-first-run', '--disable-extensions', `--window-size=${width},${height}`, '--force-device-scale-factor=1'],
    defaultViewport: { width, height },
  });
}

/**
 * 두글 편집기 화면 하나(격리된 브라우저 컨텍스트)를 연다. hub 없이 연다 — 편집기 자체는 그대로 돈다.
 * @param {{ query?: string, beforeLoad?: (page:any)=>Promise<void>, localStorage?: Record<string,string> }} [opts]
 */
export async function openEditor(browser, studioUrl, opts = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const consoleErrors = [];
  const dialogs = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 800)); });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${String(e?.stack ?? e?.message ?? e).slice(0, 1200)}`));
  // 확인 창(beforeunload·confirm·alert)은 기록하고 받아들인다 — 안 받으면 페이지가 그 자리에서 멈춘다.
  page.on('dialog', (d) => { dialogs.push({ type: d.type(), message: d.message() }); void d.accept().catch(() => {}); });
  await page.evaluateOnNewDocument((extra) => {
    try {
      localStorage.setItem('doogle.onboarded', '1');
      for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v);
    } catch { /* ignore */ }
  }, opts.localStorage ?? {});
  if (opts.beforeLoad) await opts.beforeLoad(page);
  await page.goto(`${studioUrl}/doogle.html${opts.query ?? ''}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.waitForFunction(() => !!window.rhwpStudio?.plugins?.isLoaded?.('doogle'), { timeout: 120_000 });

  /**
   * 화면(메인 스레드)이 살아 있는지 본다. `budgetMs` 안에 답이 없으면 "멈춤"으로 던진다.
   * 동작 하나를 한 뒤마다 불러 어느 동작에서 멈췄는지 가린다.
   */
  async function alive(label = '', budgetMs = 5000) {
    const started = Date.now();
    let timer;
    try {
      await Promise.race([
        page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(true)))),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`화면 멈춤(${budgetMs}ms 무응답)${label ? ` — ${label}` : ''}`)), budgetMs); }),
      ]);
    } finally { clearTimeout(timer); }
    return Date.now() - started;
  }

  /** 파일 고르기(#file-input)로 문서를 연다 — 화면의 "열기"와 같은 길. */
  async function openDocument(file) {
    const input = await page.$('#file-input');
    if (!input) throw new Error('#file-input 이 없습니다');
    const before = await page.evaluate(() => document.querySelectorAll('#scroll-container canvas').length);
    await input.uploadFile(file);
    await page.waitForFunction(() => document.querySelectorAll('#scroll-container canvas').length > 0, { timeout: 60_000 });
    await page.evaluate(() => {
      [...document.querySelectorAll('button')].find((x) => x.textContent?.trim() === '대체 글꼴로 보기')?.click();
    });
    await sleep(before > 0 ? 1200 : 800); // 첫 조판·글꼴 로드·첫 쪽 그리기가 가라앉을 시간
    await alive(`문서 열기: ${path.basename(file)}`, 15_000);
  }

  /** 지금까지 쌓인 콘솔 오류를 꺼내고 비운다. */
  function takeConsoleErrors() { return consoleErrors.splice(0); }

  async function screenshot(file) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await page.screenshot({ path: file });
    return file;
  }

  async function close() { await context.close().catch(() => {}); }

  return { page, context, consoleErrors, dialogs, alive, openDocument, takeConsoleErrors, screenshot, close };
}
