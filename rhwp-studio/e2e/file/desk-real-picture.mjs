// 실제 두글 데스크탑 창에서 그림 신고 증상의 수정이 듣는지 본다 — desk-real.mjs 와 같은 시험용 빌드·CDP 로 붙는다.
// run.mjs 에는 넣지 않는다(빌드가 필요하다). 빌드·되돌리기 방법은 desk-real.mjs 머리 주석.
//
//   node rhwp-studio/e2e/file/desk-real-picture.mjs <exe> [7724]        # 실제 창
//   node rhwp-studio/e2e/file/desk-real-picture.mjs --headless            # 같은 측정을 헤드리스(데스크탑 다리 흉내)로 — 비교용
//
// 보는 것
//  1) 아래쪽 띠: 보이는 문서 영역 맨 아래 200px 안의 글자 클릭(캐럿)·그림 클릭(선택)·끌기 — 창 크기 기본·작게·크게·최대화에서 각각
//  2) 그림 끌어 놓기 → 두 번 눌러 개체 속성 → 자리 차지 + 세로 기준 문단 → 확인 → 바로 화살표·Delete·Ctrl+Z (초점 복귀)
//  3) 여러 쪽 문서(kps-ai.hwp 77쪽)에서 그림 끌기 — 단계별 응답, longtask, 놓는 순간 소요
//  4) 같은 문서 가운데에서 10글자 타자 — 글자당 지연, longtask
//  5) 저장 → 닫기 → 다시 열기(두 번째 실행) 뒤 그림 속성 유지
// 그림 영역 도우미(e2e/picture/lib.mjs)를 가져다 쓴다(그 파일은 고치지 않는다).
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  dialogOk, dialogOpen, dialogSet, editorHasFocus, hideSidebar, inPage, listPictures, markDialog, pageToClientNoScroll, press, propsOf,
  scrollPagePointTo, selectedRef, visibleBand,
} from '../picture/lib.mjs';

const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(STUDIO, 'package.json'));
const puppeteer = require('puppeteer-core');
const HEADLESS = process.argv.includes('--headless');
const exe = HEADLESS ? null : process.argv[2];
const DEV_PORT = Number((HEADLESS ? null : process.argv[3]) ?? 7724);
const PORT_CDP = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const httpGet = (url) => new Promise((resolve) => { const q = http.get(url, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); }); q.on('error', () => resolve(null)); q.setTimeout(1500, () => { q.destroy(); resolve(null); }); });
async function waitFor(fn, ms, what) { const end = Date.now() + ms; for (;;) { if (await fn()) return; if (Date.now() > end) throw new Error(`시간 초과: ${what}`); await sleep(200); } }
const USER_PROFILE = path.join(process.env.LOCALAPPDATA, 'com.banatic.doogle', 'EBWebView', 'Default');
const mtime = async (p) => (await fs.stat(p).catch(() => null))?.mtimeMs ?? null;
const userProfileBefore = await mtime(USER_PROFILE);

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'doogle-desk-pic-'));
const docs = path.join(tmp, 'docs');
await fs.mkdir(docs);
const BIG = path.join(docs, '큰문서.hwp');
await fs.copyFile(path.join(STUDIO, 'public/samples/kps-ai.hwp'), BIG);
const PNG = path.join(STUDIO, 'public/icons/icon-192.png');
const env = {
  ...process.env,
  WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, 'wv2'),
  LOCALAPPDATA: path.join(tmp, 'localappdata'),
  DOOGLE_AGENT_DIR: path.join(tmp, 'no-agent'),
};
const facts = { mode: HEADLESS ? 'headless' : 'real-desktop', bands: [], problems: [] };
const children = [];
const launch = (args) => { const c = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }); let log = ''; c.stdout.on('data', (d) => { log += d; }); c.stderr.on('data', (d) => { log += d; }); c.logText = () => log; children.push(c); return c; };
const ps = (cmd) => new Promise((r) => { const p = spawn('powershell', ['-NoProfile', '-Command', cmd], { windowsHide: true }); let o = ''; p.stdout.on('data', (d) => { o += d; }); p.on('exit', () => r(o.trim())); });
const WIN32 = "Add-Type -Namespace W -Name U -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool MoveWindow(System.IntPtr h,int x,int y,int w,int ht,bool r); [DllImport(\"user32.dll\")] public static extern bool ShowWindow(System.IntPtr h,int c);';";
let mainPid = null;
async function setWindow(kind) {
  if (HEADLESS) return;
  const h = `(Get-Process -Id ${mainPid}).MainWindowHandle`;
  if (kind === 'max') await ps(`${WIN32} [W.U]::ShowWindow(${h}, 3) | Out-Null`);
  else {
    const [w, ht] = kind === 'small' ? [1000, 660] : kind === 'large' ? [1800, 1150] : [1400, 900];
    await ps(`${WIN32} [W.U]::ShowWindow(${h}, 9) | Out-Null; [W.U]::MoveWindow(${h}, 20, 20, ${w}, ${ht}, $true) | Out-Null`);
  }
  await sleep(1200);
}

const vite = spawn(process.execPath, [path.join(STUDIO, 'node_modules/vite/bin/vite.js'), '--config', path.join(STUDIO, 'e2e/vite.e2e.config.mjs'), '--port', String(DEV_PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: STUDIO, stdio: 'ignore', windowsHide: true });
let browser = null;
let main = null;
let page = null;
let hdEd = null;
try {
  await waitFor(async () => (await httpGet(`http://127.0.0.1:${DEV_PORT}/doogle.html`))?.status === 200, 60_000, 'vite');
  if (HEADLESS) {
    const { launchBrowser } = await import('../lib/harness.mjs');
    const { createDesk, openDeskEditor, openNative } = await import('./lib.mjs');
    browser = await launchBrowser({ width: 1400, height: 900 });
    hdEd = await openDeskEditor(browser, `http://127.0.0.1:${DEV_PORT}`, createDesk());
    page = hdEd.page;
    await openNative(hdEd, BIG);
  } else {
    main = launch([BIG]);
    mainPid = main.pid;
    await waitFor(async () => (await fs.readdir(path.join(tmp, 'wv2')).catch(() => [])).length > 0, 30_000, '임시 WebView2 폴더');
    if ((await mtime(USER_PROFILE)) !== userProfileBefore) throw new Error('사용자 WebView2 프로필이 바뀌었습니다 — 중단');
    await waitFor(async () => (await httpGet(`http://127.0.0.1:${PORT_CDP}/json/version`))?.status === 200, 60_000, 'WebView2 CDP');
    browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT_CDP}`, defaultViewport: null });
    await waitFor(async () => { page = (await browser.pages()).find((p) => p.url().includes('doogle.html')) ?? null; return !!page; }, 60_000, 'doogle.html');
  }
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror ${String(e).slice(0, 300)}`));
  page.on('dialog', (d) => { facts.dialogs = [...(facts.dialogs ?? []), d.message()]; void d.accept(); });
  await page.waitForFunction(() => !!window.rhwpStudio?.plugins?.isLoaded?.('doogle'), { timeout: 120_000 });
  const ed = {
    page,
    async alive(label = '', budget = 5000) {
      const t0 = Date.now(); let timer;
      try { await Promise.race([page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(true)))), new Promise((_, j) => { timer = setTimeout(() => j(new Error(`화면 멈춤(${budget}ms) — ${label}`)), budget); })]); } finally { clearTimeout(timer); }
      return Date.now() - t0;
    },
    takeConsoleErrors: () => consoleErrors.splice(0),
  };
  await waitFor(() => page.evaluate(() => window.__docHub?.focused?.ready && window.__docHub.focused.wasm.fileName === '큰문서.hwp'), 90_000, '큰 문서가 열리지 않았습니다');
  facts.pages = await inPage(ed, (ih, wasm) => wasm.pageCount);
  await hideSidebar(ed);
  await page.evaluate(() => {
    window.__lt = [];
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push({ start: e.startTime, dur: e.duration }); }).observe({ type: 'longtask', buffered: false }); } catch { /* */ }
  });
  const takeLT = () => page.evaluate(() => (window.__lt ?? []).splice(0));
  const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now())))));

  // ── 2) 그림 끌어 놓기(가운데 쪽) → 두 번 눌러 속성 → 자리 차지 + 문단 기준 → 확인 → 화살표·Delete·Ctrl+Z ──
  const midPage = Math.floor(facts.pages / 2);
  let band = await visibleBand(ed);
  await scrollPagePointTo(ed, midPage, 300, band.top + 200);
  const dropAt = await pageToClientNoScroll(ed, midPage, 200, 300);
  const png64 = (await fs.readFile(PNG)).toString('base64');
  // 견본에 원래 있던 그림과 구별한다 — 넣은 그림은 원래 목록에 없는 것
  const keyOf = (p) => `${p.sec}:${p.ppi}:${p.ci}`;
  const baseline = new Set((await listPictures(ed)).map(keyOf));
  facts.originalPictures = baseline.size;
  const mine = async () => (await listPictures(ed)).filter((p) => !baseline.has(keyOf(p)));
  const myPic = async () => { const m = await mine(); if (m.length !== 1) throw new Error(`넣은 그림을 하나로 가리지 못했습니다(${m.length})`); return m[0]; };
  await page.evaluate(async (b64, x, y) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const t = document.elementFromPoint(x, y);
    const dt = new DataTransfer(); dt.items.add(new File([bytes], 'pic.png', { type: 'image/png' }));
    for (const k of ['dragenter', 'dragover', 'drop']) t.dispatchEvent(new DragEvent(k, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
  }, png64, dropAt.x, dropAt.y);
  await waitFor(() => page.evaluate(() => !!document.querySelector('.modal-overlay .dialog-btn-primary')), 10_000, '그림 넣기 확인 창');
  await page.click('.modal-overlay .dialog-btn-primary');
  await waitFor(async () => (await mine()).length > 0, 15_000, '그림이 들어가지 않았습니다');
  let pic = await myPic();
  facts.inserted = { page: pic.page, w: pic.w, h: pic.h };
  band = await visibleBand(ed);
  await scrollPagePointTo(ed, pic.page, pic.y + pic.h / 2, (band.top + band.bottom) / 2);
  let c = await pageToClientNoScroll(ed, pic.page, pic.x + pic.w / 2, pic.y + pic.h / 2);
  await page.mouse.click(c.x, c.y, { count: 2 });
  await page.waitForSelector('.pp-dialog', { visible: true, timeout: 8000 });
  await markDialog(ed);
  await dialogSet(ed, 'treatAsChar', false);
  await dialogSet(ed, 'wrap-TopAndBottom', true);
  await dialogSet(ed, 'vertRel', 'Para');
  await dialogOk(ed);
  facts.propsDialog = { closed: !(await dialogOpen(ed)), focus: await editorHasFocus(ed), selected: (await selectedRef(ed))?.type ?? null };
  const p0 = await propsOf(ed);
  facts.propsApplied = { textWrap: p0?.textWrap, vertRelTo: p0?.vertRelTo, treatAsChar: p0?.treatAsChar };
  const x0 = (await myPic()).x;
  await press(ed, 'ArrowRight');
  const x1 = (await myPic()).x;
  facts.arrowMoves = x1 > x0 + 1;
  await press(ed, 'Delete');
  facts.deleteRemoves = (await mine()).length === 0;
  await press(ed, 'Control', 'z');
  facts.undoRestores = (await mine()).length === 1;
  if (!facts.propsDialog.focus || !facts.arrowMoves || !facts.deleteRemoves || !facts.undoRestores) facts.problems.push('속성 창 뒤 초점 복귀/화살표/Delete/되돌리기 중 실패');
  await ed.alive('속성 뒤');

  // 본문 글자 고르기 후보: 그림이 든 쪽 근처의 긴 본문 문단
  const para = await inPage(ed, (ih, wasm, pg) => {
    for (let p = 0; p < wasm.getParagraphCount(0); p++) {
      if (wasm.getParagraphLength(0, p) < 20) continue;
      const r = wasm.getCursorRect(0, p, 3);
      if (r && r.pageIndex >= pg) return { p, r };
    }
    return null;
  }, midPage);

  // ── 1) 아래쪽 띠 — 창 크기별 ──
  for (const size of ['default', 'small', 'large', 'max']) {
    await setWindow(size);
    const row = { size };
    band = await visibleBand(ed);
    row.band = { top: Math.round(band.top), bottom: Math.round(band.bottom), height: Math.round(band.bottom - band.top) };
    // 글자: 그 줄을 띠 아래 끝에서 40px 위로
    await press(ed, 'Escape');
    await scrollPagePointTo(ed, para.r.pageIndex, para.r.y + para.r.height / 2, band.bottom - 40);
    const tp = await pageToClientNoScroll(ed, para.r.pageIndex, para.r.x, para.r.y + para.r.height / 2);
    const hitText = await page.evaluate((x, y) => { const el = document.elementFromPoint(x, y); return `${el?.tagName}.${String(el?.className).slice(0, 40)}`; }, tp.x + 2, tp.y);
    await page.mouse.click(tp.x + 2, tp.y);
    await sleep(200);
    const pos = await inPage(ed, (ih) => ih.cursor.getPosition());
    row.textClick = { y: Math.round(tp.y), fromBottom: Math.round(band.bottom - tp.y), ok: pos.paragraphIndex === para.p, got: pos.paragraphIndex, hit: hitText };
    // 그림: 가운데를 띠 아래 끝에서 60px 위로 → 누르기 → 끌기 → 되돌리기
    pic = await myPic();
    await scrollPagePointTo(ed, pic.page, pic.y + pic.h / 2, band.bottom - 60);
    c = await pageToClientNoScroll(ed, pic.page, pic.x + pic.w / 2, pic.y + pic.h / 2);
    await page.mouse.click(c.x, c.y);
    await sleep(200);
    const sel = await selectedRef(ed);
    const before = await propsOf(ed);
    await page.mouse.move(c.x, c.y); await page.mouse.down();
    for (let i = 1; i <= 8; i++) { await page.mouse.move(c.x + i * 6, c.y - i * 4); await sleep(16); }
    await page.mouse.up(); await sleep(250);
    const after = await propsOf(ed);
    row.pictureClick = { y: Math.round(c.y), fromBottom: Math.round(band.bottom - c.y), selected: sel?.type === 'image' };
    row.pictureDrag = { dx: after ? Math.round((after.horzOffset - before.horzOffset) / 75) : null, dy: after ? Math.round((after.vertOffset - before.vertOffset) / 75) : null };
    row.pictureDrag.ok = row.pictureDrag.dx > 30 && row.pictureDrag.dy < -20;
    if (row.pictureDrag.dx) await press(ed, 'Control', 'z');
    await ed.alive(`띠 ${size}`);
    facts.bands.push(row);
    if (!row.textClick.ok || !row.pictureClick.selected || !row.pictureDrag.ok) facts.problems.push(`아래쪽 띠 실패 — 창 ${size}: ${JSON.stringify(row)}`);
  }
  await setWindow('default');

  // ── 3) 끌기 측정(77쪽) ──
  pic = await myPic();
  band = await visibleBand(ed);
  await scrollPagePointTo(ed, pic.page, pic.y + pic.h / 2, (band.top + band.bottom) / 2);
  c = await pageToClientNoScroll(ed, pic.page, pic.x + pic.w / 2, pic.y + pic.h / 2);
  await page.mouse.click(c.x, c.y); await sleep(200);
  await takeLT();
  const steps = [];
  await page.mouse.move(c.x, c.y); await page.mouse.down();
  for (let i = 1; i <= 15; i++) {
    const t0 = Date.now();
    await page.mouse.move(c.x + i * 4, c.y + i * 3);
    await frame();
    steps.push(Date.now() - t0);
  }
  const tUp = Date.now();
  await page.mouse.up();
  await frame();
  const dropMs = Date.now() - tUp;
  await ed.alive('끌기 뒤');
  const lt = await takeLT();
  steps.sort((a, b) => a - b);
  facts.drag = { stepMedianMs: steps[7], stepMaxMs: steps.at(-1), dropMs, longtasks: lt.length, longtaskMaxMs: Math.round(Math.max(0, ...lt.map((x) => x.dur))) };

  // ── 4) 가운데 쪽에서 10글자 타자 ──
  await press(ed, 'Escape');
  band = await visibleBand(ed);
  await scrollPagePointTo(ed, para.r.pageIndex, para.r.y + para.r.height / 2, (band.top + band.bottom) / 2);
  const tp = await pageToClientNoScroll(ed, para.r.pageIndex, para.r.x, para.r.y + para.r.height / 2);
  await page.mouse.click(tp.x + 2, tp.y); await sleep(300);
  await takeLT();
  const per = [];
  for (const ch of 'abcdefghij') {
    const t0 = Date.now();
    await page.keyboard.press(ch);
    await frame();
    per.push(Date.now() - t0);
  }
  const lt2 = await takeLT();
  const sorted = [...per].sort((a, b) => a - b);
  facts.typing = { perCharMs: per, medianMs: sorted[5], maxMs: sorted.at(-1), longtasks: lt2.length, longtaskMaxMs: Math.round(Math.max(0, ...lt2.map((x) => x.dur))) };
  facts.typedOk = await inPage(ed, (ih, wasm) => wasm.searchAllText('abcdefghij', true, true).length === 1);

  // ── 5) 저장 → 닫기 → 다시 열기 → 그림 속성 ──
  const pr = await myPic();
  const keep = pr ? await propsOf(ed, { type: 'image', sec: pr.sec, ppi: pr.ppi, ci: pr.ci }) : null;
  facts.beforeSave = keep ? { textWrap: keep.textWrap, vertRelTo: keep.vertRelTo, horzRelTo: keep.horzRelTo, width: keep.width, height: keep.height, treatAsChar: keep.treatAsChar } : null;
  if (HEADLESS) {
    facts.persist = 'headless 모드는 저장 왕복을 file 영역 시험이 덮는다';
  } else {
    await page.keyboard.down('Control'); await page.keyboard.press('KeyS'); await page.keyboard.up('Control');
    await waitFor(() => page.evaluate(() => !window.__docHub.focused.documentState.isDirty()), 30_000, '저장이 끝나지 않았습니다');
    await page.keyboard.down('Control'); await page.keyboard.press('KeyW'); await page.keyboard.up('Control');
    await waitFor(() => page.evaluate(() => window.__docHub.sessions.length === 0), 10_000, '탭이 닫히지 않았습니다');
    launch([BIG]);
    await waitFor(() => page.evaluate(() => window.__docHub?.focused?.ready && window.__docHub.focused.wasm.fileName === '큰문서.hwp'), 90_000, '다시 열리지 않았습니다');
    await sleep(800);
    const pics = await mine();
    facts.reopenNewPictures = pics.length;
    const ref = pics[0] ? { type: 'image', sec: pics[0].sec, ppi: pics[0].ppi, ci: pics[0].ci } : null;
    const re = ref ? await propsOf(ed, ref) : null;
    facts.afterReopen = re ? { textWrap: re.textWrap, vertRelTo: re.vertRelTo, horzRelTo: re.horzRelTo, width: re.width, height: re.height, treatAsChar: re.treatAsChar } : null;
    facts.reopenTyped = await inPage(ed, (ih, wasm) => wasm.searchAllText('abcdefghij', true, true).length);
    if (JSON.stringify(facts.afterReopen) !== JSON.stringify(facts.beforeSave)) facts.problems.push('저장 뒤 다시 연 그림 속성이 다릅니다');
  }
  facts.consoleErrors = consoleErrors.filter((t) => !/Failed to load resource/.test(t)).slice(0, 5);
  if (!HEADLESS) facts.userProfileUnchanged = (await mtime(USER_PROFILE)) === userProfileBefore;
  console.log(JSON.stringify(facts, null, 2));
  console.log(facts.problems.length ? 'DESK-PICTURE PROBLEMS' : 'DESK-PICTURE PASS');
  if (facts.problems.length) process.exitCode = 1;
} catch (error) {
  console.log(JSON.stringify(facts, null, 2));
  console.log('DESK-PICTURE FAIL', error?.stack ?? error);
  for (const ch of children) console.log('--- exe log', ch.logText().slice(-1200));
  process.exitCode = 1;
} finally {
  if (HEADLESS) { await hdEd?.close(); await browser?.close().catch(() => {}); } else { try { await browser?.disconnect(); } catch { /* */ } }
  for (const ch of children) { try { ch.kill(); } catch { /* */ } }
  vite.kill();
  await sleep(1500);
  await ps(`Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -match [regex]::Escape('${tmp.replace(/'/g, "''")}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`);
  await sleep(1500);
  await fs.rm(tmp, { recursive: true, force: true }).catch((e) => console.log('임시 폴더 지우기 실패', e.message));
  if (!HEADLESS) await fs.rm(path.join(process.env.LOCALAPPDATA, 'com.banatic.doogle.e2e'), { recursive: true, force: true }).catch(() => {});
}
