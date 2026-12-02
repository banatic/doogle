// 실제 두글 데스크탑 창에서 큰 문서 타자 지연과 "측정 준비 미루기"(canvas-view.ts) 뒤 화면 정확성을 본다.
// run.mjs 에는 넣지 않는다(시험용 빌드 필요 — desk-real.mjs 머리 주석, devUrl 포트만 인자로 맞춘다).
//
//   node rhwp-studio/e2e/file/desk-real-typing.mjs <exe> [7734]
//
//  1) kps-ai.hwp(77쪽) 가운데 문단에서 10글자 — 글자당 지연(누름→2프레임), longtask
//  2) 그 문서에 없던 글자(한자·기호·글자 크기 바꾼 한글·영문)를 빠르게 친 직후 캡처 vs 1.5초 쉰 뒤 캡처 — 픽셀 차이 영역,
//     글이 다 들어갔는지, 캐럿이 엔진이 말하는 글자 끝 자리에 있는지(직후·쉰 뒤)
//  3) 빈 문서에서 같은 글자열 — 직후/쉰 뒤 차이, 글자당 지연
// 캡처는 screenshots/file/typing-*.png
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { hideSidebar, inPage, pageToClientNoScroll, scrollPagePointTo, visibleBand } from '../picture/lib.mjs';

const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = path.join(STUDIO, 'e2e', 'screenshots', 'file');
const require = createRequire(path.join(STUDIO, 'package.json'));
const puppeteer = require('puppeteer-core');
const { PNG } = require('pngjs');
const pmMod = require('pixelmatch');
const pixelmatch = pmMod.default ?? pmMod;
const exe = process.argv[2];
const DEV_PORT = Number(process.argv[3] ?? 7734);
const PORT_CDP = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const httpGet = (url) => new Promise((resolve) => { const q = http.get(url, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode })); }); q.on('error', () => resolve(null)); q.setTimeout(1500, () => { q.destroy(); resolve(null); }); });
async function waitFor(fn, ms, what) { const end = Date.now() + ms; for (;;) { if (await fn()) return; if (Date.now() > end) throw new Error(`시간 초과: ${what}`); await sleep(200); } }
const USER_PROFILE = path.join(process.env.LOCALAPPDATA, 'com.banatic.doogle', 'EBWebView', 'Default');
const mtime = async (p) => (await fs.stat(p).catch(() => null))?.mtimeMs ?? null;
const userProfileBefore = await mtime(USER_PROFILE);
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'doogle-desk-typing-'));
const BIG = path.join(tmp, '큰문서.hwp');
await fs.copyFile(path.join(STUDIO, 'public/samples/kps-ai.hwp'), BIG);
const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, 'wv2'), LOCALAPPDATA: path.join(tmp, 'lad'), DOOGLE_AGENT_DIR: path.join(tmp, 'no-agent') };
const ps = (cmd) => new Promise((r) => { const p = spawn('powershell', ['-NoProfile', '-Command', cmd], { windowsHide: true }); p.on('exit', r); });
const facts = { problems: [] };
const vite = spawn(process.execPath, [path.join(STUDIO, 'node_modules/vite/bin/vite.js'), '--config', path.join(STUDIO, 'e2e/vite.e2e.config.mjs'), '--port', String(DEV_PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: STUDIO, stdio: 'ignore', windowsHide: true });
let browser = null;
let main = null;
try {
  await fs.mkdir(SHOTS, { recursive: true });
  await waitFor(async () => (await httpGet(`http://127.0.0.1:${DEV_PORT}/doogle.html`))?.status === 200, 60_000, 'vite');
  main = spawn(exe, [BIG], { env, stdio: 'ignore' });
  await waitFor(async () => (await fs.readdir(path.join(tmp, 'wv2')).catch(() => [])).length > 0, 30_000, '임시 WebView2 폴더');
  if ((await mtime(USER_PROFILE)) !== userProfileBefore) throw new Error('사용자 프로필이 바뀌었습니다 — 중단');
  await waitFor(async () => (await httpGet(`http://127.0.0.1:${PORT_CDP}/json/version`))?.status === 200, 60_000, 'CDP');
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT_CDP}`, defaultViewport: null });
  let page = null;
  await waitFor(async () => { page = (await browser.pages()).find((p) => p.url().includes('doogle.html')) ?? null; return !!page; }, 60_000, 'page');
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push(`pageerror ${String(e).slice(0, 200)}`));
  await page.waitForFunction(() => !!window.rhwpStudio?.plugins?.isLoaded?.('doogle'), { timeout: 120_000 });
  const ed = { page, alive: async () => 0, takeConsoleErrors: () => errors.splice(0) };
  await waitFor(() => page.evaluate(() => window.__docHub?.focused?.ready && window.__docHub.focused.wasm.fileName === '큰문서.hwp'), 90_000, '큰 문서');
  await hideSidebar(ed);
  facts.renderBackend = await page.evaluate(() => window.__docHub.focused.engine.canvasView.getRenderBackend?.() ?? null);
  await page.evaluate(() => { window.__lt = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ type: 'longtask' }); } catch { /* */ } });
  const takeLT = () => page.evaluate(() => (window.__lt ?? []).splice(0));
  const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(0)))));
  const keyCombo = async (mods, k) => { for (const m of mods) await page.keyboard.down(m); await page.keyboard.press(k); for (const m of [...mods].reverse()) await page.keyboard.up(m); };

  /** 글자 하나씩: ASCII 는 키, 나머지는 문자 입력(IME 확정과 같은 insertText) */
  async function typeFast(text) {
    for (const ch of text) {
      if (/^[ -~]$/.test(ch)) await page.keyboard.press(ch === ' ' ? 'Space' : ch);
      else await page.keyboard.sendCharacter(ch);
    }
  }
  async function measureTyping(label, chars = 'abcdefghij') {
    await takeLT();
    const per = [];
    for (const ch of chars) {
      const t0 = Date.now();
      if (/^[ -~]$/.test(ch)) await page.keyboard.press(ch); else await page.keyboard.sendCharacter(ch);
      await frame();
      per.push(Date.now() - t0);
    }
    const lt = await takeLT();
    const s = [...per].sort((a, b) => a - b);
    return { label, perCharMs: per, medianMs: s[5], maxMs: s.at(-1), longtasks: lt.length, longtaskMaxMs: Math.round(Math.max(0, ...lt)) };
  }
  /** 캐럿 요소 자리 vs 엔진이 말하는 지금 캐럿 자리(화면 좌표) */
  async function caretCheck() {
    return inPage(ed, (ih, wasm) => {
      const pos = ih.cursor.getPosition();
      const r = wasm.getCursorRect(pos.sectionIndex, pos.paragraphIndex, pos.charOffset);
      const sc = ih.container.querySelector('#scroll-content');
      const zoom = ih.viewportManager.getZoom();
      const b = sc.getBoundingClientRect();
      const ex = b.left + ih.virtualScroll.getPageLeftResolved(r.pageIndex, sc.clientWidth) + r.x * zoom;
      const ey = b.top + ih.virtualScroll.getPageOffset(r.pageIndex) + r.y * zoom;
      const el = ih.container.querySelector('.caret');
      const cr = el?.getBoundingClientRect();
      return { engine: { x: Math.round(ex), y: Math.round(ey) }, caret: cr ? { x: Math.round(cr.left), y: Math.round(cr.top), visible: cr.height > 0 } : null, dx: cr ? Math.round(cr.left - ex) : null, dy: cr ? Math.round(cr.top - ey) : null, pos };
    });
  }
  /** 캐럿 줄 둘레(위 140px·아래 60px, 쪽 폭)를 뜬다 */
  async function clipAroundCaret() {
    return inPage(ed, (ih) => {
      const c = ih.container.getBoundingClientRect();
      const el = ih.container.querySelector('.caret').getBoundingClientRect();
      const top = Math.max(c.top, el.top - 140);
      return { x: Math.round(c.left), y: Math.round(top), width: Math.round(Math.min(c.width, innerWidth - c.left - 4)), height: Math.round(Math.min(el.bottom + 60, c.bottom) - top) };
    });
  }
  function diffPng(aBuf, bBuf, name) {
    const a = PNG.sync.read(aBuf); const b = PNG.sync.read(bBuf);
    const d = new PNG({ width: a.width, height: a.height });
    const n = pixelmatch(a.data, b.data, d.data, a.width, a.height, { threshold: 0.1 });
    // 차이 영역 테두리 상자
    let x0 = a.width, y0 = a.height, x1 = -1, y1 = -1;
    for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) { const i = (y * a.width + x) * 4; if (d.data[i] === 255 && d.data[i + 1] === 0 && d.data[i + 2] === 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
    return { pixels: n, box: x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, diffPng: d };
  }
  const MIX = ['Mix漢字テスト★※→①', 'BIG큰글자Ω', ' 끝end'];
  async function accuracy(tag, parts = MIX) {
    if (parts === MIX) {
      // 빠르게: 앞 조각 → 글자 크게(Ctrl+] 세 번) → 둘째 조각 → 원래대로(Ctrl+[ 세 번) → 셋째 조각
      await typeFast(MIX[0]);
      for (let i = 0; i < 3; i++) await keyCombo(['Control'], ']');
      await typeFast(MIX[1]);
      for (let i = 0; i < 3; i++) await keyCombo(['Control'], '[');
      await typeFast(MIX[2]);
    } else {
      for (const p of parts) await typeFast(p);
    }
    await frame();
    const scrollTop = () => page.evaluate(() => Math.round(document.querySelector('#scroll-container').scrollTop));
    const clip = await clipAroundCaret();
    const caretNow = await caretCheck();
    const stNow = await scrollTop();
    const shotNow = await page.screenshot({ clip });
    const stAfterShot = await scrollTop();
    // 쉬는 동안 스크롤 위치가 바뀌는지 50ms 마다 본다
    const track = [];
    for (let i = 0; i < 30; i++) { track.push(await scrollTop()); await sleep(50); }
    await frame();
    const caretLater = await caretCheck();
    const shotLater = await page.screenshot({ clip });
    const scroll = { now: stNow, afterShot: stAfterShot, later: await scrollTop(), changes: track.filter((v, i) => i > 0 && v !== track[i - 1]).length, min: Math.min(...track), max: Math.max(...track) };
    // 깜박임으로 캐럿이 꺼진 순간일 수 있다 — 확인용으로 캐럿을 보이게 해 한 장 더 뜬다(캐럿과 글자 끝을 견주려고)
    await page.evaluate(() => { const el = document.querySelector('#scroll-container .caret'); if (el) { el.style.setProperty('visibility', 'visible', 'important'); el.style.setProperty('opacity', '1', 'important'); el.style.setProperty('animation', 'none', 'important'); } });
    await frame();
    await fs.writeFile(path.join(SHOTS, `typing-${tag}-later-caret.png`), await page.screenshot({ clip }));
    await page.evaluate(() => { const el = document.querySelector('#scroll-container .caret'); if (el) { el.style.removeProperty('visibility'); el.style.removeProperty('opacity'); el.style.removeProperty('animation'); } });
    await fs.writeFile(path.join(SHOTS, `typing-${tag}-now.png`), shotNow);
    await fs.writeFile(path.join(SHOTS, `typing-${tag}-later.png`), shotLater);
    const d = diffPng(shotNow, shotLater);
    if (d.pixels) await fs.writeFile(path.join(SHOTS, `typing-${tag}-diff.png`), PNG.sync.write(d.diffPng));
    const present = await inPage(ed, (ih, wasm, ps2) => ps2.map((p) => wasm.searchAllText(p.trim(), true, true).length), parts);
    return { scroll, clip: { w: clip.width, h: clip.height }, diffPixels: d.pixels, diffRatio: Number((d.pixels / (clip.width * clip.height)).toFixed(5)), diffBox: d.box, caretNow: { dx: caretNow.dx, dy: caretNow.dy }, caretLater: { dx: caretLater.dx, dy: caretLater.dy }, caretMovedOnSettle: caretNow.caret && caretLater.caret ? { x: caretLater.caret.x - caretNow.caret.x, y: caretLater.caret.y - caretNow.caret.y } : null, textPresent: present };
  }

  // ── 1) 77쪽 가운데에서 10글자 ──
  const pages = await inPage(ed, (ih, wasm) => wasm.pageCount);
  const para = await inPage(ed, (ih, wasm, pg) => {
    for (let p = 0; p < wasm.getParagraphCount(0); p++) {
      if (wasm.getParagraphLength(0, p) < 20) continue;
      const r = wasm.getCursorRect(0, p, 3);
      if (r && r.pageIndex >= pg) return { p, r };
    }
    return null;
  }, Math.floor(pages / 2));
  const band = await visibleBand(ed);
  await scrollPagePointTo(ed, para.r.pageIndex, para.r.y + para.r.height / 2, (band.top + band.bottom) / 2);
  const tp = await pageToClientNoScroll(ed, para.r.pageIndex, para.r.x, para.r.y + para.r.height / 2);
  await page.mouse.click(tp.x + 2, tp.y);
  await sleep(400);
  facts.big = { pages, para: para.p, typing: await measureTyping('77쪽 가운데 영문') };
  await sleep(800);
  facts.big.typingKo = await measureTyping('77쪽 가운데 한글', '한글타자시험입니다');
  await sleep(800);
  facts.big.accuracy = await accuracy('big');
  await sleep(800);
  // 한글만 빠르게 20글자 → 쉬기
  facts.bigKo = { accuracy: await accuracy('big-ko', ['가나다라마바사아자차카타파하거너더러머버']) };

  // ── 3) 빈 문서 ──
  await keyCombo(['Alt'], 'n');
  await waitFor(() => page.evaluate(() => window.__docHub.focused?.ready && window.__docHub.focused.wasm.fileName === '새 문서.hwp'), 30_000, '새 문서');
  await sleep(600);
  const bp = await pageToClientNoScroll(ed, 0, 120, 110);
  await page.mouse.click(bp.x, bp.y);
  await sleep(300);
  facts.blank = { typing: await measureTyping('빈 문서') };
  await sleep(800);
  facts.blank.accuracy = await accuracy('blank');

  for (const [k, v] of Object.entries({ big: facts.big, bigKo: facts.bigKo, blank: facts.blank })) {
    const a = v.accuracy;
    if (a.textPresent.some((n) => n !== 1)) facts.problems.push(`${k}: 친 글이 다 들어가지 않음 ${JSON.stringify(a.textPresent)}`);
    if (Math.abs(a.caretNow.dx) > 2 || Math.abs(a.caretLater.dx) > 2 || Math.abs(a.caretNow.dy) > 2 || Math.abs(a.caretLater.dy) > 2) facts.problems.push(`${k}: 캐럿이 엔진 자리와 다름 ${JSON.stringify([a.caretNow, a.caretLater])}`);
    if (a.diffPixels > 200) facts.problems.push(`${k}: 쉰 뒤 다시 그리며 ${a.diffPixels}px 달라짐 ${JSON.stringify(a.diffBox)}`);
  }
  facts.consoleErrors = errors.filter((t) => !/Failed to load resource/.test(t)).slice(0, 5);
  facts.userProfileUnchanged = (await mtime(USER_PROFILE)) === userProfileBefore;
  console.log(JSON.stringify(facts, null, 2));
  console.log(facts.problems.length ? 'DESK-TYPING PROBLEMS' : 'DESK-TYPING PASS');
  if (facts.problems.length) process.exitCode = 1;
} catch (error) {
  console.log(JSON.stringify(facts, null, 2));
  console.log('DESK-TYPING FAIL', error?.stack ?? error);
  process.exitCode = 1;
} finally {
  try { await browser?.disconnect(); } catch { /* */ }
  try { main?.kill(); } catch { /* */ }
  vite.kill();
  await sleep(1500);
  await ps(`Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -match [regex]::Escape('${tmp.replace(/'/g, "''")}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`);
  await sleep(1500);
  await fs.rm(tmp, { recursive: true, force: true }).catch((e) => console.log('임시 폴더 지우기 실패', e.message));
  await fs.rm(path.join(process.env.LOCALAPPDATA, 'com.banatic.doogle.e2e'), { recursive: true, force: true }).catch(() => {});
}
