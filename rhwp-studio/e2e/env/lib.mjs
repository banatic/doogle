// 환경 조건 행렬 E2E 도우미 — 화면 배율(DPR)·확대·스크롤·사이드바·창 크기·테마를 바꿔 가며
// 그림·도형을 넣고 옮기고, 결과를 **화면 픽셀**로 판정한다.
//
// 판정 원칙: 앱의 좌표 공식(virtualScroll.getPageOffset·getPageLeftResolved × zoom)은 쓰지 않는다.
//  - 누를 자리는 DOM 에 실제로 그려진 쪽 캔버스의 화면 사각형(getBoundingClientRect)에서 고른다.
//  - 결과는 화면 캡처(PNG, 장치 픽셀)에서 단색 견본(자홍색) 그림의 경계 상자, 또는 앞뒤 캡처의 차이로 찾는다.
//  - 앱 공식은 준비 단계(3쪽으로 스크롤하기)에만 쓴다.
// 엔진 API 는 준비와 확인(개체 수·골라짐·쪽 번호 읽기)에만 쓴다. 동작은 마우스·키보드·리본 단추로 한다.
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {
  E2E_DIR, STUDIO_DIR, openEditor, sleep, startStudio, waitFor,
} from '../lib/harness.mjs';

export { sleep, waitFor };

const require = createRequire(path.join(STUDIO_DIR, 'package.json'));
const { PNG } = require('pngjs');

export const PORT = Number(process.env.E2E_PORT || 7728);
export const SHOTS = path.join(E2E_DIR, 'screenshots', 'env');
export const FIXTURES = path.join(os.tmpdir(), 'doogle-e2e-env-fixtures');

/** 픽셀 판정 허용 오차(CSS px). */
export const TOL = 3;
/** 견본 그림 원본 크기(px). */
export const PIC_W = 200;
export const PIC_H = 120;

// ─── 페이지 안 공통 접근 ───────────────────────────────────

const PAGE_PRELUDE = `
  const __s = window.__docHub?.focused;
  const ih = __s?.engine?.inputHandler ?? window.__inputHandler;
  const wasm = __s?.wasm ?? window.__wasm;
`;

/** evaluate 에 `(ih, wasm, arg) => …` 함수를 넘긴다. */
export async function inPage(ed, fn, arg) {
  return ed.page.evaluate(new Function('fnSrc', 'arg', `${PAGE_PRELUDE}
    const f = (0, eval)('(' + fnSrc + ')');
    return f(ih, wasm, arg);`), fn.toString(), arg ?? null);
}

// ─── 브라우저·서버 ─────────────────────────────────────────

const CHROME_CANDIDATES = [
  process.env.DOOGLE_E2E_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);

/**
 * 브라우저를 띄운다. realDpr 를 주면 진짜 `--force-device-scale-factor` 와 창 크기로 띄운다(창 크기 = 조건 창 크기).
 * 주지 않으면 배율 1 로 띄우고, 화면마다 `page.setViewport({deviceScaleFactor})`(CDP Emulation)로 배율을 흉내 낸다.
 */
export async function launchEnvBrowser({ realDpr = null, width = 1920, height = 1080 } = {}) {
  let executablePath = null;
  for (const c of CHROME_CANDIDATES) { try { await fs.access(c); executablePath = c; break; } catch { /* 다음 */ } }
  if (!executablePath) throw new Error('Chrome 을 찾지 못했습니다 — DOOGLE_E2E_CHROME 에 실행 파일 경로를 주세요');
  const puppeteer = require('puppeteer-core');
  const args = ['--no-first-run', '--disable-extensions', `--window-size=${width},${height}`];
  args.push(`--force-device-scale-factor=${realDpr ?? 1}`);
  return puppeteer.launch({ executablePath, headless: true, args, defaultViewport: null });
}

export async function startEnvStudio(log = () => {}) {
  return startStudio({ port: PORT, log });
}

// ─── 준비물 ───────────────────────────────────────────────

/** 순 자홍색(#FF00FF) PNG — 화면에서 경계 상자를 찾기 쉬운 단색 견본. */
export async function ensureMagentaPng() {
  await fs.mkdir(FIXTURES, { recursive: true });
  const file = path.join(FIXTURES, `magenta-${PIC_W}x${PIC_H}.png`);
  try { await fs.access(file); return file; } catch { /* 만든다 */ }
  const png = new PNG({ width: PIC_W, height: PIC_H });
  for (let i = 0; i < PIC_W * PIC_H; i++) {
    png.data[i * 4] = 255; png.data[i * 4 + 1] = 0; png.data[i * 4 + 2] = 255; png.data[i * 4 + 3] = 255;
  }
  await fs.writeFile(file, PNG.sync.write(png));
  return file;
}

/**
 * 여러 쪽(4쪽 넘게) 문서를 한 번 만들어 hwp 로 둔다. 8줄마다 짧은 글, 나머지는 빈 문단 —
 * 오른쪽·빈 줄 자리에 도형을 그려도 글자 픽셀과 섞이지 않는다.
 */
export async function ensureMultiPageDoc(browser, studioUrl) {
  await fs.mkdir(FIXTURES, { recursive: true });
  const file = path.join(FIXTURES, 'multipage.hwp');
  try { await fs.access(file); return file; } catch { /* 만든다 */ }
  const ed = await openEditor(browser, studioUrl, { beforeLoad: (p) => p.setViewport({ width: 1600, height: 1000, deviceScaleFactor: 1 }) });
  try {
    await ed.page.waitForSelector('.dg-ce-primary', { visible: true, timeout: 30_000 });
    await ed.page.click('.dg-ce-primary');
    await ed.page.waitForFunction(() => (window.__docHub?.focused?.wasm?.pageCount ?? 0) > 0, { timeout: 30_000 });
    await sleep(800);
    for (let i = 0; i < 170; i++) {
      if (i % 8 === 0) await ed.page.keyboard.sendCharacter(`Line ${i} env`);
      await ed.page.keyboard.press('Enter');
    }
    await sleep(500);
    const n = await inPage(ed, (ih, wasm) => wasm.pageCount);
    if (n < 4) throw new Error(`여러 쪽 문서가 4쪽이 안 된다(${n}쪽)`);
    const b64 = await inPage(ed, (ih, wasm) => {
      const bytes = wasm.exportHwp();
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(s);
    });
    await fs.writeFile(file, Buffer.from(b64, 'base64'));
  } finally {
    await ed.close();
  }
  return file;
}

// ─── 조건 적용 ────────────────────────────────────────────

/**
 * 조건 하나에 맞춘 편집기 화면을 연다.
 * cond = { dpr, w, h, zoom: 50|100|150|200|'fit-page'|'fit-width', scroll: 'top'|'page3', sidebar: bool, theme: 'light'|'dark', realDpr?: bool }
 */
export async function openCondition(browser, studioUrl, cond, docFile) {
  const ed = await openEditor(browser, studioUrl, {
    beforeLoad: async (page) => {
      if (!cond.realDpr) await page.setViewport({ width: cond.w, height: cond.h, deviceScaleFactor: cond.dpr });
      await page.evaluateOnNewDocument(() => {
        window.__longTasks = [];
        try {
          new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longTasks.push(e.duration); })
            .observe({ type: 'longtask', buffered: true });
        } catch { /* 없음 */ }
      });
    },
  });
  ed.cond = cond;
  const dpr = await ed.page.evaluate(() => window.devicePixelRatio);
  const inner = await ed.page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  if (Math.abs(dpr - cond.dpr) > 0.01) throw new Error(`배율이 조건과 다름: devicePixelRatio=${dpr}, 조건 ${cond.dpr}`);
  if (cond.realDpr) {
    // 진짜 배율로 띄운 창은 창 틀만큼 보이는 영역이 작다 — 실제 크기를 조건으로 삼는다
    ed.cond = { ...cond, w: inner.w, h: inner.h };
  } else if (Math.abs(inner.w - cond.w) > 2 || Math.abs(inner.h - cond.h) > 2) throw new Error(`창 크기가 조건과 다름: ${inner.w}×${inner.h}, 조건 ${cond.w}×${cond.h}`);
  await ed.openDocument(docFile);
  await ed.page.waitForFunction(() => (window.__docHub?.focused?.wasm?.pageCount ?? 0) >= 4, { timeout: 30_000 });
  // 캐럿은 깜박여 앞뒤 캡처 차이에 섞인다 — 판정과 무관하니 늘 숨긴다.
  // html.e2e-clean 일 때는 개체 선택 테두리·손잡이도 숨겨 순수한 문서 픽셀만 남긴다.
  await ed.page.addStyleTag({ content: `.caret,.caret-composition{visibility:hidden!important}
    html.e2e-clean .table-object-layer{visibility:hidden!important}` });
  if (cond.theme === 'dark') await runCommand(ed, 'view:theme-dark');
  await setSidebar(ed, !!cond.sidebar);
  await applyZoom(ed, cond.zoom);
  // 문서를 연 사람처럼 첫 쪽 본문을 한 번 눌러 캐럿을 1쪽에 둔다(견본 파일은 캐럿이 끝 쪽에 저장돼 있다).
  await scrollToTop(ed);
  const vis = await visiblePageRegion(ed);
  await ed.page.mouse.click(Math.round(vis.page.left + vis.page.width * 0.5), Math.round(vis.page.top + vis.page.height * 0.12));
  await sleep(250);
  if (cond.scroll === 'page3') await scrollToPage3Middle(ed);
  await settle(ed);
  ed.takeConsoleErrors();
  return ed;
}

export async function runCommand(ed, id, params) {
  await ed.page.evaluate((id, params) => window.rhwpStudio.automation.execute(id, params ?? {}, { allowDialog: true }), id, params ?? null);
  await sleep(250);
}

/** 확대 바꾸기 — 앱 명령(view:zoom-*)으로. */
export async function applyZoom(ed, zoom) {
  const id = typeof zoom === 'number' ? `view:zoom-${zoom}` : `view:zoom-${zoom}`;
  await runCommand(ed, id);
  await sleep(500);
  if (typeof zoom === 'number') {
    const z = await currentZoom(ed);
    if (Math.abs(z - zoom / 100) > 0.001) throw new Error(`확대가 ${zoom}% 로 바뀌지 않았다(지금 ${Math.round(z * 1000) / 10}%)`);
  }
}

export async function currentZoom(ed) {
  return inPage(ed, (ih) => ih.viewportManager.getZoom());
}

/** 오른쪽 사이드바(에이전트)를 열거나 닫는다 — 리본 오른쪽 끝 단추를 마우스로 누른다. */
export async function setSidebar(ed, open) {
  const isOpen = () => ed.page.evaluate(() => { const p = document.getElementById('side-panel-host'); return !!p && !p.hidden && p.getBoundingClientRect().width > 0; });
  if ((await isOpen()) === open) return;
  const btn = await ed.page.$('.dg-panel-toggle');
  if (!btn) throw new Error('사이드바 여닫기 단추(.dg-panel-toggle)가 없다');
  await btn.click();
  await waitFor(async () => (await isOpen()) === open, 3000, `사이드바 ${open ? '열림' : '닫힘'}`);
  await sleep(500);
}

/** 조건의 스크롤 자리로 다시 간다(3쪽 가운데 또는 맨 위). */
export async function reposition(ed) {
  if (ed.cond.scroll === 'page3') await scrollToPage3Middle(ed);
  else await scrollToTop(ed);
  await inPage(ed, (ih) => { ih.container.scrollLeft = 0; });
  await settle(ed);
}

/** 문서 맨 위로. */
export async function scrollToTop(ed) {
  await inPage(ed, (ih) => { ih.container.scrollTop = 0; ih.container.dispatchEvent(new Event('scroll')); });
  await sleep(300);
}

/** 3쪽(인덱스 2) 가운데가 화면 가운데에 오게 스크롤한다(준비 단계 — 이 한 곳만 앱의 쪽 위치를 쓴다). */
export async function scrollToPage3Middle(ed) {
  await inPage(ed, (ih) => {
    const c = ih.container;
    const zoom = ih.viewportManager.getZoom();
    const vs = ih.virtualScroll;
    const mid = vs.getPageOffset(2) + (vs.getPageHeight ? vs.getPageHeight(2) : 1123 * zoom) / 2;
    c.scrollTop = Math.max(0, mid - c.clientHeight / 2);
    c.dispatchEvent(new Event('scroll'));
  });
  await sleep(600);
}

/** 그리기·조판이 가라앉을 때까지 두 프레임 + 잠깐. */
export async function settle(ed, ms = 350) {
  await ed.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  await sleep(ms);
}

// ─── 화면 영역 ────────────────────────────────────────────

/**
 * 지금 화면에서 실제로 보이는 쪽 영역(CSS px, client 좌표) — DOM 에 그려진 쪽 캔버스 사각형과
 * 편집 영역 띠의 교집합. 사이드바가 편집 영역 위에 떠 있으면 그 부분은 뺀다.
 */
export async function visiblePageRegion(ed) {
  const r = await ed.page.evaluate(() => {
    const c = document.getElementById('scroll-container');
    const cr = c.getBoundingClientRect();
    const cs = getComputedStyle(c);
    const band = {
      left: cr.left + parseFloat(cs.paddingLeft), right: cr.left + c.clientWidth - parseFloat(cs.paddingRight),
      top: cr.top + parseFloat(cs.paddingTop), bottom: cr.top + c.clientHeight - parseFloat(cs.paddingBottom),
    };
    const side = document.getElementById('side-panel-host');
    if (side && !side.hidden) {
      const s = side.getBoundingClientRect();
      if (s.width > 0 && s.left < band.right && s.right > band.left) band.right = Math.min(band.right, s.left);
    }
    let best = null;
    for (const cv of c.querySelectorAll('canvas')) {
      const q = cv.getBoundingClientRect();
      if (q.width < 150 || q.height < 150) continue;
      const ix = Math.max(0, Math.min(q.right, band.right) - Math.max(q.left, band.left));
      const iy = Math.max(0, Math.min(q.bottom, band.bottom) - Math.max(q.top, band.top));
      const area = ix * iy;
      if (!best || area > best.area) best = { area, page: { left: q.left, top: q.top, right: q.right, bottom: q.bottom, width: q.width, height: q.height } };
    }
    if (!best || best.area <= 0) return { band, page: null, region: null };
    const p = best.page;
    const region = { left: Math.max(p.left, band.left), top: Math.max(p.top, band.top), right: Math.min(p.right, band.right), bottom: Math.min(p.bottom, band.bottom) };
    region.width = region.right - region.left; region.height = region.bottom - region.top;
    return { band, page: p, region };
  });
  if (!r.region) throw new Error('화면에 보이는 쪽 캔버스가 없다');
  return r;
}

/** 영역 안 비율 자리(relX, relY)의 client 점. 정수 CSS px 로 맞춘다. */
export function pointIn(region, relX, relY) {
  return { x: Math.round(region.left + region.width * relX), y: Math.round(region.top + region.height * relY) };
}

/** 그 점 아래가 편집 화면인지(다른 것이 가리지 않는지) 본다. */
export async function assertEditorAt(ed, p, what) {
  const r = await ed.page.evaluate((x, y) => {
    const el = document.elementFromPoint(x, y);
    const c = document.getElementById('scroll-container');
    if (!el) return '(없음)';
    if (c.contains(el)) return null;
    return `${el.tagName}.${String(el.className).slice(0, 60)}`;
  }, p.x, p.y);
  if (r) throw new Error(`${what} (${p.x},${p.y}) 를 다른 요소가 가림: ${r}`);
}

// ─── 화면 캡처·픽셀 판정 ───────────────────────────────────

/**
 * 화면을 캡처해 PNG 로 푼다. clean 이면 개체 선택 테두리·손잡이를 숨기고 찍는다.
 * 마우스는 편집 영역 밖(상태 표시줄 쪽 왼쪽 아래)으로 옮겨 hover 표시가 섞이지 않게 한다.
 */
export async function capture(ed, { clean = false, park = true } = {}) {
  if (park) await ed.page.mouse.move(2, ed.cond.h - 2);
  if (clean) await ed.page.evaluate(() => document.documentElement.classList.add('e2e-clean'));
  await settle(ed, 150);
  const buf = await ed.page.screenshot({ type: 'png', captureBeyondViewport: false });
  if (clean) await ed.page.evaluate(() => document.documentElement.classList.remove('e2e-clean'));
  const png = PNG.sync.read(Buffer.from(buf));
  png.scale = png.width / ed.cond.w;
  png.raw = buf;
  return png;
}

export async function saveShot(png, name) {
  await fs.mkdir(SHOTS, { recursive: true });
  const file = path.join(SHOTS, `${name.replace(/[^\p{L}\p{N}_.-]+/gu, '_')}.png`);
  await fs.writeFile(file, png.raw);
  return file;
}

function isMagenta(d, i) {
  const r = d[i], g = d[i + 1], b = d[i + 2];
  return r >= 200 && b >= 200 && g <= 90;
}

/**
 * 영역(CSS px) 안 자홍색 픽셀의 경계 상자(CSS px). 없거나 너무 적으면 null.
 * 가장자리 안티에일리어싱 반쯤 섞인 픽셀은 판정 문턱으로 걸러진다(±1 장치 픽셀).
 */
export function magentaBox(png, region) {
  const s = png.scale;
  const x0 = Math.max(0, Math.floor(region.left * s)), x1 = Math.min(png.width, Math.ceil(region.right * s));
  const y0 = Math.max(0, Math.floor(region.top * s)), y1 = Math.min(png.height, Math.ceil(region.bottom * s));
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, n = 0;
  const d = png.data;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (!isMagenta(d, (y * png.width + x) * 4)) continue;
      n++;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (n < 30) return null;
  return toCss({ minX, minY, maxX, maxY, n }, s);
}

/** 앞뒤 캡처에서 바뀐 픽셀(어느 채널이든 thr 넘게 다름)의 경계 상자(CSS px). 없으면 null. */
export function diffBox(a, b, region, thr = 60) {
  if (a.width !== b.width || a.height !== b.height) throw new Error('캡처 크기가 다르다');
  const s = a.scale;
  const x0 = Math.max(0, Math.floor(region.left * s)), x1 = Math.min(a.width, Math.ceil(region.right * s));
  const y0 = Math.max(0, Math.floor(region.top * s)), y1 = Math.min(a.height, Math.ceil(region.bottom * s));
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, n = 0;
  const p = a.data, q = b.data;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * a.width + x) * 4;
      if (Math.abs(p[i] - q[i]) <= thr && Math.abs(p[i + 1] - q[i + 1]) <= thr && Math.abs(p[i + 2] - q[i + 2]) <= thr) continue;
      n++;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (n < 4) return null;
  return toCss({ minX, minY, maxX, maxY, n }, s);
}

function toCss(b, s) {
  const r = (v) => Math.round(v * 10) / 10;
  return { left: r(b.minX / s), top: r(b.minY / s), right: r((b.maxX + 1) / s), bottom: r((b.maxY + 1) / s),
    width: r((b.maxX + 1 - b.minX) / s), height: r((b.maxY + 1 - b.minY) / s), n: b.n };
}

export function fmtBox(b) {
  return b ? `(${b.left},${b.top})-(${b.right},${b.bottom}) ${b.width}×${b.height}` : '(없음)';
}

// ─── 판정 ─────────────────────────────────────────────────

export class Checks {
  constructor() { this.fails = []; }
  near(a, b, tol, msg) { if (!(Math.abs(a - b) <= tol)) this.fails.push(`${msg}: ${Math.round(a * 10) / 10} ≉ ${Math.round(b * 10) / 10} (허용 ±${tol})`); }
  ok(c, msg) { if (!c) this.fails.push(msg); }
  done() { if (this.fails.length) throw new Error(`확인 실패 ${this.fails.length}건:\n  - ${this.fails.join('\n  - ')}`); }
}

/** 동작 하나 뒤: 멈춤 없음 + 콘솔 오류 없음 + 1.5초 넘게 메인 스레드를 잡은 일 없음. */
export async function healthy(ed, label) {
  await ed.alive(label, 8000);
  const errs = ed.takeConsoleErrors().filter((e) => !/favicon|Failed to load resource|ERR_CONNECTION_REFUSED|WebSocket|net::ERR|hub/i.test(e));
  const long = await ed.page.evaluate(() => (window.__longTasks ?? []).splice(0));
  const worst = long.reduce((m, d) => Math.max(m, d), 0);
  if (errs.length) throw new Error(`콘솔 오류 — ${label}:\n  ${errs.join('\n  ')}`);
  if (worst > 1500) throw new Error(`거의 멈춤 — ${label}: 메인 스레드를 ${Math.round(worst)}ms 잡음`);
}

// ─── 엔진 읽기(확인용) ─────────────────────────────────────

export async function listObjects(ed, types = ['image', 'shape', 'line', 'group']) {
  return inPage(ed, (ih, wasm, types) => {
    const out = [];
    for (let p = 0; p < wasm.pageCount; p++) {
      for (const c of wasm.getPageControlLayout(p).controls) {
        if (!types.includes(c.type) || c.headerFooter) continue;
        out.push({ page: p, type: c.type, sec: c.secIdx, ppi: c.paraIdx, ci: c.controlIdx, x: c.x, y: c.y, w: c.w, h: c.h });
      }
    }
    return out;
  }, types);
}

export async function selectedRef(ed) {
  return inPage(ed, (ih) => {
    if (!ih.cursor.isInPictureObjectSelection()) return null;
    const r = ih.cursor.getSelectedPictureRef();
    return r ? JSON.parse(JSON.stringify(r)) : null;
  });
}

/** 지금 화면 점 아래 쪽 번호(확인·보고용 — 판정은 픽셀로 한다). */
export async function pageAtClient(ed, p) {
  return inPage(ed, (ih, wasm, a) => {
    const sc = ih.container.querySelector('#scroll-content');
    const r = sc.getBoundingClientRect();
    return ih.virtualScroll.getPageAtPoint(a.x - r.left, a.y - r.top);
  }, p);
}

/** 개체 선택 손잡이(DOM)의 화면 중심. */
export async function handleCenters(ed) {
  return inPage(ed, (ih) => {
    const hs = ih.pictureObjectRenderer?.handles ?? [];
    const out = {};
    for (const h of hs) {
      const q = h.el.getBoundingClientRect();
      if (q.width === 0) continue;
      out[h.dir] = { x: q.left + q.width / 2, y: q.top + q.height / 2 };
    }
    return out;
  });
}

// ─── 입력 ─────────────────────────────────────────────────

export async function press(ed, ...keys) {
  const k = ed.page.keyboard;
  for (const x of keys.slice(0, -1)) await k.down(x);
  await k.press(keys[keys.length - 1]);
  for (const x of keys.slice(0, -1).reverse()) await k.up(x);
  await sleep(200);
}

export async function undo(ed) { await press(ed, 'Control', 'z'); await settle(ed); }

export async function openRibbonTab(ed, id) {
  const sel = `#dg-tab-${id}`;
  await ed.page.waitForSelector(sel, { visible: true, timeout: 5000 });
  const selected = await ed.page.$eval(sel, (b) => b.getAttribute('aria-selected') === 'true');
  if (!selected) {
    const r = await ed.page.$eval(sel, (b) => { const q = b.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; });
    await ed.page.mouse.click(r.x, r.y);
  }
  await sleep(200);
}

/** 리본 단추(data-cmd)를 마우스로 누른다. */
export async function clickRibbon(ed, cmdId, tabId = 'insert') {
  await openRibbonTab(ed, tabId);
  const box = await ed.page.evaluate((id, tabId) => {
    const root = document.getElementById(`dg-rpanel-${tabId}`) ?? document;
    const el = [...root.querySelectorAll(`[data-cmd="${id}"]`)].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, cmdId, tabId);
  if (!box) throw new Error(`리본 단추가 보이지 않음: ${cmdId}`);
  await ed.page.mouse.click(box.x, box.y);
  await sleep(200);
}

/** 리본 [그림] → 파일 고르기 → 배치 모드. */
export async function pickImage(ed, file) {
  await openRibbonTab(ed, 'insert');
  const box = await ed.page.evaluate(() => {
    const el = [...document.querySelectorAll('#dg-rpanel-insert [data-cmd="insert:image"]')].find((e) => e.getBoundingClientRect().width > 0);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (!box) throw new Error('리본 [그림] 단추가 보이지 않음');
  // 앞 동작 직후 첫 누르기가 리본 상태 갱신에 먹히는 때가 있다 — 파일 고르기 창이 안 뜨면 한 번 더 누른다
  let chooser = null;
  for (let i = 0; i < 2 && !chooser; i++) {
    [chooser] = await Promise.all([
      ed.page.waitForFileChooser({ timeout: 6_000 }).catch(() => null),
      ed.page.mouse.click(box.x, box.y),
    ]);
  }
  if (!chooser) throw new Error('리본 [그림] 을 눌러도 파일 고르기 창이 뜨지 않는다(두 번 눌러 봄)');
  await chooser.accept([file]);
  await waitFor(() => inPage(ed, (ih) => !!ih.imagePlacementMode && !!ih.imagePlacementData), 15_000, '그림 배치 모드');
}

/** 마우스로 a → b 끌기(단계마다 한 프레임). */
export async function drag(ed, a, b, steps = 8) {
  const m = ed.page.mouse;
  await m.move(a.x, a.y);
  await m.down();
  for (let i = 1; i <= steps; i++) {
    await m.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
    await ed.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
  }
  await m.up();
  await sleep(300);
}

/** 리본 [도형] → 고르기 판 n 번째. 0 직선 1 사각형 2 타원 3 다각형 4 호 5 직선 연결선 … */
export const SHAPE_INDEX = { line: 0, rectangle: 1, ellipse: 2, polygon: 3, arc: 4, 'connector-straight': 5 };

export async function pickShape(ed, kind) {
  await clickRibbon(ed, 'insert:shape', 'insert');
  await ed.page.waitForSelector('.shape-picker', { visible: true, timeout: 5000 });
  const btn = await ed.page.evaluate((i) => {
    const el = document.querySelectorAll('.shape-picker .shape-picker-btn')[i];
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, SHAPE_INDEX[kind]);
  await ed.page.mouse.click(btn.x, btn.y);
  await sleep(200);
}

export function rectOf(a, b) {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y),
    width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}
