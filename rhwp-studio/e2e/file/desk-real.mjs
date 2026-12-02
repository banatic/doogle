// 실제 두글 데스크탑(Tauri 디버그 빌드)을 띄워 WebView2 CDP 로 붙는 시험 — run.mjs 에는 넣지 않는다(빌드가 필요하다).
//
//   1) 시험용 빌드(사용자 앱과 다른 identifier, devUrl 7724, CDP 9333). 다른 rustc 가 돌고 있으면 끝난 뒤에:
//      cd doogle-desk
//      $env:TAURI_CONFIG='{"identifier":"com.banatic.doogle.e2e","build":{"devUrl":"http://127.0.0.1:7724","beforeDevCommand":""},"app":{"windows":[{"label":"main","url":"doogle.html","title":"두글 e2e","width":1400,"height":900,"minWidth":1000,"minHeight":640,"resizable":true,"decorations":false,"shadow":true,"dragDropEnabled":false,"additionalBrowserArgs":"--remote-debugging-port=9333 --remote-allow-origins=* --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"}]}}'
//      cargo build        (WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS 는 wry 가 인자를 직접 넘겨 먹지 않는다 — 그래서 창 설정으로 넣는다)
//   2) node rhwp-studio/e2e/file/desk-real.mjs doogle-desk/target/debug/doogle-desk.exe 7724
//   3) 끝나면 TAURI_CONFIG 없이 cargo build 를 다시 해 디버그 실행 파일을 원래 설정으로 돌린다.
//
// 덮는 것: 명령줄 인자로 파일 열기, Ctrl+S → 디스크의 실제 바이트(CFB·임시 파일 안 남음), 그림 끌어 놓기 → 저장,
// 두 번째 실행(단일 인스턴스)으로 파일 둘 넘기기 → 디스크에서 다시 읽은 문서에 편집·그림, 창 닫기 가드(WM_CLOSE → 확인 창 →
// 취소면 창 유지, 저장 안 함이면 종료). WebView2 데이터는 임시 폴더(WEBVIEW2_USER_DATA_FOLDER), AI hub 는 없는 폴더라 뜨지 않는다.
// 사용자 프로필(%LOCALAPPDATA%\com.banatic.doogle\EBWebView\Default)의 시각이 바뀌면 중단·실패한다.
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(STUDIO, 'package.json'));
const puppeteer = require('puppeteer-core');
const exe = process.argv[2];
const DEV_PORT = Number(process.argv[3] ?? 7724);
const PORT_CDP = 9333;
const USER_PROFILE = path.join(process.env.LOCALAPPDATA, 'com.banatic.doogle', 'EBWebView', 'Default');
const mtime = async (p) => (await fs.stat(p).catch(() => null))?.mtimeMs ?? null;
const userProfileBefore = await mtime(USER_PROFILE);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const httpGet = (url) => new Promise((resolve) => { const q = http.get(url, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); }); q.on('error', () => resolve(null)); q.setTimeout(1500, () => { q.destroy(); resolve(null); }); });
async function waitFor(fn, ms, what) { const end = Date.now() + ms; for (;;) { if (await fn()) return; if (Date.now() > end) throw new Error(`시간 초과: ${what}`); await sleep(200); } }

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'doogle-desk-real-'));
const docs = path.join(tmp, 'docs');
await fs.mkdir(docs);
const A = path.join(docs, '실제-a.hwp');
const B = path.join(docs, '실제-b.hwpx');
await fs.copyFile(path.join(STUDIO, 'public/samples/shift-return.hwp'), A);
await fs.copyFile(path.join(STUDIO, 'public/samples/form-002.hwpx'), B);
const env = {
  ...process.env,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT_CDP}`,
  WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, 'wv2'),
  LOCALAPPDATA: path.join(tmp, 'localappdata'),
  DOOGLE_AGENT_DIR: path.join(tmp, 'no-agent'),
};
const facts = {};
const children = [];
const launch = (args) => { const c = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false }); let log = ''; c.stdout.on('data', (d) => { log += d; }); c.stderr.on('data', (d) => { log += d; }); c.logText = () => log; children.push(c); return c; };

// 1) 서버(감시 꺼진 e2e 설정)
const vite = spawn(process.execPath, [path.join(STUDIO, 'node_modules/vite/bin/vite.js'), '--config', path.join(STUDIO, 'e2e/vite.e2e.config.mjs'), '--port', String(DEV_PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: STUDIO, stdio: 'ignore', windowsHide: true });
let browser = null;
let main = null;
try {
  await waitFor(async () => (await httpGet(`http://127.0.0.1:${DEV_PORT}/doogle.html`))?.status === 200, 60_000, 'vite');
  // 2) 명령줄 인자로 파일 열기
  const t0 = Date.now();
  main = launch([A]);
  // 사용자 프로필을 쓰지 않는지 먼저 본다 — 임시 WebView2 폴더가 생겨야 하고, 사용자 프로필 시각은 그대로여야 한다
  await waitFor(async () => (await fs.readdir(path.join(tmp, 'wv2')).catch(() => [])).length > 0, 30_000, '임시 WebView2 데이터 폴더가 생기지 않았습니다(환경 변수가 먹지 않음) — 중단');
  if ((await mtime(USER_PROFILE)) !== userProfileBefore) throw new Error('사용자 WebView2 프로필이 바뀌었습니다 — 중단');
  facts.tempProfile = await fs.readdir(path.join(tmp, 'wv2'));
  await waitFor(async () => (await httpGet(`http://127.0.0.1:${PORT_CDP}/json/version`))?.status === 200, 60_000, 'WebView2 CDP');
  facts.cdpMs = Date.now() - t0;
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT_CDP}`, defaultViewport: null });
  let page = null;
  await waitFor(async () => { const pages = await browser.pages(); page = pages.find((p) => p.url().includes('doogle.html')) ?? null; return !!page; }, 60_000, 'doogle.html 페이지');
  page.on('dialog', (d) => { facts.dialogs = [...(facts.dialogs ?? []), d.message()]; void d.accept(); });
  await page.waitForFunction(() => !!window.rhwpStudio?.plugins?.isLoaded?.('doogle'), { timeout: 120_000 });
  const tabsNow = () => page.evaluate(() => window.__docHub.sessions.map((s) => ({ name: s.wasm.fileName, ready: s.ready, dirty: s.documentState.isDirty(), handle: s.wasm.currentFileHandle?.path ?? null })));
  await waitFor(async () => (await tabsNow()).some((s) => s.name === '실제-a.hwp' && s.ready), 60_000, '명령줄로 준 파일이 열리지 않았습니다');
  facts.argOpenMs = Date.now() - t0;
  facts.argOpen = await tabsNow();
  facts.isDesk = await page.evaluate(() => typeof window.__TAURI_INTERNALS__?.invoke === 'function');
  // 3) 편집 → Ctrl+S → 디스크의 실제 바이트
  const original = await fs.readFile(A);
  const box = await page.evaluate(() => { const c = document.querySelector('#scroll-container canvas'); const r = c.getBoundingClientRect(); return { x: r.x + Math.min(300, r.width / 2), y: r.y + 120 }; });
  await page.mouse.click(box.x, box.y);
  await sleep(200);
  await page.keyboard.type('REALDESK', { delay: 15 });
  await page.keyboard.down('Control'); await page.keyboard.press('KeyS'); await page.keyboard.up('Control');
  await waitFor(async () => !(await tabsNow())[0].dirty, 20_000, 'Ctrl+S 뒤에도 저장 안 됨');
  const saved = await fs.readFile(A);
  facts.save = { before: original.length, after: saved.length, changed: !original.equals(saved), cfb: saved.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1', leftoverTmp: (await fs.readdir(docs)).filter((f) => !/^실제-[ab]\./.test(f)) };
  // 4) 그림 넣기(끌어다 놓기) → 저장
  const png = await fs.readFile(path.join(STUDIO, 'public/favicon.png')).catch(async () => fs.readFile(path.join(STUDIO, 'public/icons/icon-192.png')).catch(() => null));
  if (png) {
    const before = await page.evaluate(() => ((c) => (typeof c === 'string' ? JSON.parse(c) : c))(window.__wasm.getControls()).filter((c) => /gso|pic/.test(c.ctrlId)).length);
    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const t = document.querySelector('#scroll-container'); const r = t.getBoundingClientRect();
      const dt = new DataTransfer(); dt.items.add(new File([bytes], 'pic.png', { type: 'image/png' }));
      const o = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.x + 300, clientY: r.y + 200 };
      t.dispatchEvent(new DragEvent('dragover', o)); t.dispatchEvent(new DragEvent('drop', o));
    }, png.toString('base64'));
    await sleep(800);
    // 그림 넣기 확인 창
    await page.evaluate(() => { const b = document.querySelector('.modal-overlay .dialog-btn-primary, dialog[open] .dialog-btn-primary'); b?.click(); });
    await waitFor(async () => (await page.evaluate(() => ((c) => (typeof c === 'string' ? JSON.parse(c) : c))(window.__wasm.getControls()).filter((c) => /gso|pic/.test(c.ctrlId)).length)) > before, 15_000, '그림이 들어가지 않았습니다');
    await page.keyboard.down('Control'); await page.keyboard.press('KeyS'); await page.keyboard.up('Control');
    await waitFor(async () => !(await tabsNow())[0].dirty, 20_000, '그림 넣은 뒤 저장 안 됨');
    facts.picture = { before, saved: true };
  } else facts.picture = 'png 견본 없음';
  // 5) 탭 닫고 두 번째 실행으로 A·B 넘기기 → 새 탭(디스크를 다시 읽음)
  await page.keyboard.down('Control'); await page.keyboard.press('KeyW'); await page.keyboard.up('Control');
  await waitFor(async () => (await tabsNow()).length === 0, 10_000, '탭이 닫히지 않았습니다');
  const second = launch([A, B]);
  const secondExit = await new Promise((r) => { second.on('exit', (code) => r(code)); setTimeout(() => r('still running'), 20_000); });
  await waitFor(async () => { const t = await tabsNow(); return t.length === 2 && t.every((s) => s.ready); }, 60_000, '두 번째 실행으로 넘긴 파일이 열리지 않았습니다');
  facts.secondInstance = { exit: secondExit, tabs: await tabsNow() };
  facts.reopened = await page.evaluate(() => {
    const s = window.__docHub.sessions.find((x) => x.wasm.fileName === '실제-a.hwp');
    return { text: s.wasm.searchAllText('REALDESK', true, true).length, pictures: ((c) => (typeof c === 'string' ? JSON.parse(c) : c))(s.wasm.getControls()).filter((c) => /gso|pic/.test(c.ctrlId)).length };
  });
  // 6) 창 닫기 가드: 저장 안 한 문서 → OS 닫기(WM_CLOSE) → 확인 창 → 취소 → 창 살아 있음 → 다시 → 저장 안 함 → 종료
  await page.mouse.click(box.x, box.y);
  await page.keyboard.type('DIRTY', { delay: 15 });
  await waitFor(async () => (await tabsNow()).some((s) => s.dirty), 5000, '더러워지지 않음');
  const closeWindow = () => new Promise((r) => { const ps = spawn('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${main.pid}).CloseMainWindow() | Out-Null`], { windowsHide: true }); ps.on('exit', r); });
  const modalButtons = () => page.evaluate(() => [...document.querySelectorAll('.modal-overlay button, dialog[open] button')].map((b) => b.textContent.trim()).filter(Boolean));
  await closeWindow();
  await waitFor(async () => (await modalButtons()).length > 0, 10_000, '창 닫기에서 저장 확인 창이 뜨지 않았습니다');
  facts.closeGuardButtons = await modalButtons();
  await page.evaluate(() => [...document.querySelectorAll('.modal-overlay button, dialog[open] button')].find((b) => b.textContent.trim() === '취소').click());
  await sleep(1500);
  facts.aliveAfterCancel = main.exitCode === null;
  await closeWindow();
  await waitFor(async () => (await modalButtons()).length > 0, 10_000, '두 번째 닫기에서 확인 창이 뜨지 않았습니다');
  await page.evaluate(() => [...document.querySelectorAll('.modal-overlay button, dialog[open] button')].find((b) => /저장 안 함/.test(b.textContent)).click());
  const exitCode = await new Promise((r) => { if (main.exitCode !== null) r(main.exitCode); main.on('exit', (c) => r(c)); setTimeout(() => r('still running'), 15_000); });
  facts.exitAfterDiscard = exitCode;
  facts.fileAfterDiscard = (await fs.readFile(A)).length;
  console.log(JSON.stringify(facts, null, 2));
  assert.equal(facts.isDesk, true);
  assert.ok(facts.save.changed && facts.save.cfb, '저장한 파일이 바뀌지 않았거나 HWP(CFB) 가 아닙니다');
  assert.deepEqual(facts.save.leftoverTmp, [], '임시 파일이 남았습니다');
  assert.equal(facts.reopened.text, 1, '다시 연 파일에 편집이 없습니다');
  if (typeof facts.picture === 'object') assert.ok(facts.reopened.pictures > facts.picture.before, `다시 연 파일에 넣은 그림이 없습니다(${facts.picture.before} → ${facts.reopened.pictures})`);
  assert.equal(facts.secondInstance.tabs.length, 2, '두 번째 실행으로 넘긴 두 파일이 모두 열리지 않았습니다');
  assert.equal(facts.aliveAfterCancel, true, '닫기를 취소했는데 창이 닫혔습니다');
  assert.notEqual(facts.exitAfterDiscard, 'still running', '저장 안 함을 골랐는데 창이 닫히지 않았습니다');
  facts.userProfileUnchanged = (await mtime(USER_PROFILE)) === userProfileBefore;
  assert.ok(facts.userProfileUnchanged, '사용자 WebView2 프로필이 바뀌었습니다');
  console.log('DESK-REAL PASS');
} catch (error) {
  console.log(JSON.stringify(facts, null, 2));
  console.log('DESK-REAL FAIL', error?.stack ?? error);
  for (const c of children) console.log('--- exe log', c.logText().slice(-1500));
  process.exitCode = 1;
} finally {
  try { await browser?.disconnect(); } catch { /* */ }
  for (const c of children) { try { c.kill(); } catch { /* */ } }
  vite.kill();
  await sleep(1500);
  // 남은 WebView2 프로세스(임시 프로필을 쓰는 것만) 정리
  await new Promise((r) => { const ps = spawn('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | Where-Object { $_.CommandLine -match [regex]::Escape('${tmp.replace(/'/g, "''")}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`], { windowsHide: true }); ps.on('exit', r); });
  await sleep(1500);
  await fs.rm(tmp, { recursive: true, force: true }).catch((e) => console.log('임시 폴더 지우기 실패', e.message));
  // Tauri 가 시험용 identifier 의 앱 데이터 폴더를 빈 채로 만든다 — 시험이 만든 것만 지운다
  await fs.rm(path.join(process.env.LOCALAPPDATA, 'com.banatic.doogle.e2e'), { recursive: true, force: true }).catch(() => {});
}
