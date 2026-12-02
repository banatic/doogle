// 명령 전수·도형·쪽 구성 영역 E2E 도우미 — 하네스(lib/harness.mjs) 위에 이 영역 시험이 같이 쓰는 준비·확인 함수를 둔다.
//
// 원칙(README): 사용자 동작은 마우스·키보드·리본 단추로 몰고, 엔진 API 는 준비와 확인에만 쓴다.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  E2E_DIR, PUBLIC_SAMPLES, launchBrowser, openEditor, sleep, startStudio, waitFor,
} from '../lib/harness.mjs';

export { sleep, waitFor, PUBLIC_SAMPLES };
const here = path.dirname(fileURLToPath(import.meta.url));
export const PORT = Number(process.env.E2E_PORT || 7726);
export const SHOTS = path.join(E2E_DIR, 'screenshots', 'layout');
export const OUT_DIR = path.join(here, '.out');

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

async function installLongTaskProbe(page) {
  await page.evaluateOnNewDocument(() => {
    window.__longTasks = [];
    try {
      const po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__longTasks.push({ start: e.startTime, dur: e.duration });
      });
      po.observe({ type: 'longtask', buffered: true });
    } catch { /* 지원 안 하면 비워 둔다 */ }
  });
}

export async function setup(log = () => {}, browserOpts = {}) {
  const studio = await startStudio({ port: PORT, log });
  let browser;
  try { browser = await launchBrowser(browserOpts); } catch (e) { await studio.stop(); throw e; }
  return {
    studio, browser,
    async open(opts = {}) {
      return openEditor(browser, studio.url, { ...opts, beforeLoad: async (page) => { await installLongTaskProbe(page); if (opts.beforeLoad) await opts.beforeLoad(page); } });
    },
    async close() {
      await browser.close().catch(() => {});
      await studio.stop().catch(() => {});
    },
  };
}

/** 시험 정의 */
export function T(name, run, opts = {}) { return { name, run, opts }; }

export function assert(cond, msg) { if (!cond) throw new Error(msg); }

/** 확인을 모아 마지막에 한꺼번에 던진다. */
export class Checks {
  constructor() { this.fails = []; }
  ok(cond, msg) { if (!cond) this.fails.push(msg); return !!cond; }
  eq(a, e, msg) { const A = JSON.stringify(a); const E = JSON.stringify(e); if (A !== E) this.fails.push(`${msg}: 기대 ${E}, 실제 ${A}`); return A === E; }
  done() { if (this.fails.length) throw new Error(`${this.fails.length}건 실패\n  - ${this.fails.join('\n  - ')}`); }
}

// ─── 준비 ───────────────────────────────────────────────

/** 시작 화면의 "새 문서" 단추로 빈 문서를 만든다. */
export async function newBlank(ed) {
  const { page } = ed;
  await page.waitForSelector('.dg-ce-primary', { visible: true, timeout: 30_000 });
  await page.click('.dg-ce-primary');
  await page.waitForFunction(() => {
    const s = window.__docHub?.focused;
    return !!s?.wasm && s.wasm.pageCount > 0 && document.querySelectorAll('#scroll-container canvas').length > 0;
  }, { timeout: 30_000 });
  await sleep(600);
  await ed.alive('새 문서');
  await hideSidebar(ed);
  await clickBody(ed);
}

/** 견본 문서를 연다(파일 고르기). */
export async function openSample(ed, file) {
  const p = path.isAbsolute(file) ? file : path.join(PUBLIC_SAMPLES, file);
  await ed.openDocument(p);
  await waitFor(() => inPage(ed, (ih) => !!ih), 30_000, '입력 처리기');
  await hideSidebar(ed);
}

export async function hideSidebar(ed) {
  const open = await ed.page.evaluate(() => { const p = document.getElementById('side-panel-host'); return !!p && !p.hidden; });
  if (!open) return;
  const btn = await ed.page.$('.dg-panel-toggle');
  if (btn) await btn.click();
  await waitFor(() => ed.page.evaluate(() => document.getElementById('side-panel-host')?.hidden !== false), 3000, '사이드바 접힘').catch(() => {});
  await sleep(300);
}

/** 본문 첫 줄 근처를 눌러 캐럿을 둔다. */
export async function clickBody(ed, page = 0, x = 120, y = 110) {
  const p = await pageToClient(ed, page, x, y);
  await ed.page.mouse.click(p.x, p.y);
  await sleep(120);
}

// ─── 좌표 ─────────────────────────────────────────────

/** 쪽 좌표(px, 배율 1) → 화면 좌표. 그 자리가 보이도록 먼저 스크롤한다. */
export async function pageToClient(ed, pageIdx, x, y) {
  return inPage(ed, (ih, wasm, a) => {
    const container = ih.container;
    const sc = container.querySelector('#scroll-content');
    const zoom = ih.viewportManager.getZoom();
    const vs = ih.virtualScroll;
    const top = vs.getPageOffset(a.pageIdx) + a.y * zoom;
    const cs = getComputedStyle(container);
    const padT = parseFloat(cs.paddingTop) || 0;
    const padB = parseFloat(cs.paddingBottom) || 0;
    const cRect = container.getBoundingClientRect();
    const visTop = container.scrollTop + padT;
    const visBot = container.scrollTop + cRect.height - padB;
    if (top < visTop + 60 || top > visBot - 60) {
      container.scrollTop = Math.max(0, top - padT - (cRect.height - padT - padB) / 2);
      container.dispatchEvent(new Event('scroll'));
    }
    const r = sc.getBoundingClientRect();
    const left = vs.getPageLeftResolved(a.pageIdx, sc.clientWidth);
    return { x: r.left + left + a.x * zoom, y: r.top + top, zoom };
  }, { pageIdx, x, y });
}

/** 쪽 좌표 → 화면 좌표 (스크롤하지 않는다). */
export async function pageToClientNoScroll(ed, pageIdx, x, y) {
  return inPage(ed, (ih, wasm, a) => {
    const sc = ih.container.querySelector('#scroll-content');
    const zoom = ih.viewportManager.getZoom();
    const r = sc.getBoundingClientRect();
    return { x: r.left + ih.virtualScroll.getPageLeftResolved(a.pageIdx, sc.clientWidth) + a.x * zoom, y: r.top + ih.virtualScroll.getPageOffset(a.pageIdx) + a.y * zoom, zoom };
  }, { pageIdx, x, y });
}

/** 문서 영역 중 실제로 보이는 화면 띠(리본·상태 표시줄에 가리지 않은 부분). */
export async function visibleBand(ed) {
  return inPage(ed, (ih) => {
    const c = ih.container;
    const r = c.getBoundingClientRect();
    const cs = getComputedStyle(c);
    return { top: r.top + parseFloat(cs.paddingTop), bottom: r.bottom - parseFloat(cs.paddingBottom), left: r.left, right: r.right, rectTop: r.top, rectBottom: r.bottom };
  });
}

/** 쪽 좌표 (page, y) 가 화면 clientY 에 오도록 스크롤한다. */
export async function scrollPagePointTo(ed, pageIdx, y, clientY) {
  await inPage(ed, (ih, wasm, a) => {
    const c = ih.container;
    const sc = c.querySelector('#scroll-content');
    const zoom = ih.viewportManager.getZoom();
    const contentY = ih.virtualScroll.getPageOffset(a.pageIdx) + a.y * zoom;
    const now = sc.getBoundingClientRect().top + contentY;
    c.scrollTop = Math.max(0, c.scrollTop + (now - a.clientY));
    c.dispatchEvent(new Event('scroll'));
  }, { pageIdx, y, clientY });
  await sleep(250);
}

/** 화면 좌표 아래 요소 설명(가림 확인용). */
export async function elementAt(ed, x, y) {
  return inPage(ed, (ih, wasm, a) => {
    const el = document.elementFromPoint(a.x, a.y);
    if (!el) return { inEditor: false, desc: '(없음)' };
    return { inEditor: ih.container.contains(el), desc: `${el.tagName}#${el.id}.${String(el.className).slice(0, 60)}` };
  }, { x, y });
}

// ─── 입력 ─────────────────────────────────────────────

export async function press(ed, ...keys) {
  const k = ed.page.keyboard;
  for (const x of keys.slice(0, -1)) await k.down(x);
  await k.press(keys[keys.length - 1]);
  for (const x of keys.slice(0, -1).reverse()) await k.up(x);
  await sleep(100);
}

export async function typeText(ed, text) {
  await ed.page.keyboard.type(text, { delay: 5 });
  await sleep(100);
}

/** 키보드 초점이 편집기 입력에 있는가. */
export async function editorHasFocus(ed) {
  return inPage(ed, (ih) => document.activeElement === ih.textarea);
}

export async function activeDesc(ed) {
  return ed.page.evaluate(() => {
    const a = document.activeElement;
    if (!a) return '(없음)';
    return `${a.tagName}#${a.id}.${String(a.className).slice(0, 50)}[${a.getAttribute('aria-label') ?? ''}]`;
  });
}

// ─── 읽기 ─────────────────────────────────────────────

/** 커서 위치 */
export async function cursorPos(ed) {
  return inPage(ed, (ih) => JSON.parse(JSON.stringify(ih.getCursorPosition())));
}

/** 본문 전체 글(구역·문단 순, 문단은 \n). */
export async function bodyText(ed) {
  return inPage(ed, (ih, wasm) => {
    const out = [];
    const secs = wasm.getSectionCount();
    for (let s = 0; s < secs; s++) {
      const n = wasm.getParagraphCount(s);
      for (let p = 0; p < n; p++) {
        const len = wasm.getParagraphLength(s, p);
        out.push(len ? wasm.getTextRange(s, p, 0, len) : '');
      }
    }
    return out.join('\n');
  });
}

export async function pageCount(ed) { return inPage(ed, (ih, wasm) => wasm.pageCount); }

/** 모든 쪽의 개체 배치 목록(type 필터 선택). */
export async function listControls(ed, types = null) {
  return inPage(ed, (ih, wasm, types) => {
    const out = [];
    for (let p = 0; p < wasm.pageCount; p++) {
      for (const c of wasm.getPageControlLayout(p).controls) {
        if (types && !types.includes(c.type)) continue;
        out.push({ page: p, type: c.type, sec: c.secIdx, ppi: c.paraIdx, ci: c.controlIdx, x: c.x, y: c.y, w: c.w, h: c.h,
          cellPath: c.cellPath, headerFooter: c.headerFooter });
      }
    }
    return out;
  }, types);
}

export async function undoDepth(ed) { return inPage(ed, (ih) => ih.history?.undoStack?.length ?? -1); }

// ─── 멈춤·느림 감지 ───────────────────────────────────────

export async function takeLongTasks(ed) {
  return ed.page.evaluate(() => (window.__longTasks ?? []).splice(0));
}

const NOISE = /favicon|Failed to load resource.*(404|hub)|ERR_CONNECTION_REFUSED|WebSocket|net::ERR/i;

export function realErrors(list, allow = []) {
  return list.filter((e) => !NOISE.test(e) && !allow.some((re) => re.test(e)));
}

/** 동작 하나를 재며 돌린다: 끝난 뒤 화면 응답, 콘솔 오류, longtask. */
export async function act(ed, label, fn, { budget = 3000, wallBudget = 15000, allowConsole = [] } = {}) {
  await takeLongTasks(ed);
  const t0 = Date.now();
  const ret = await fn();
  await ed.alive(label, 15_000);
  const wall = Date.now() - t0;
  const tasks = await takeLongTasks(ed);
  const worst = tasks.reduce((m, t) => Math.max(m, t.dur), 0);
  const errs = realErrors(ed.takeConsoleErrors(), allowConsole);
  if (errs.length) throw new Error(`콘솔 오류 — ${label}:\n  ${errs.join('\n  ')}`);
  if (worst > budget) throw new Error(`거의 멈춤 — ${label}: 메인 스레드를 ${Math.round(worst)}ms 잡음(기준 ${budget}ms)`);
  if (wall > wallBudget) throw new Error(`느림 — ${label}: ${wall}ms(기준 ${wallBudget}ms)`);
  return ret;
}

// ─── 리본·창 ─────────────────────────────────────────

export async function openRibbonTab(ed, id) {
  const { page } = ed;
  const sel = `#dg-tab-${id}`;
  await page.waitForSelector(sel, { visible: true, timeout: 5000 });
  const selected = await page.$eval(sel, (b) => b.getAttribute('aria-selected') === 'true');
  if (!selected) {
    const r = await page.$eval(sel, (b) => { const q = b.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; });
    await page.mouse.click(r.x, r.y);
  }
  await sleep(150);
}

/** 리본 단추(data-cmd)를 마우스로 누른다. 탭 id 를 주면 그 탭을 먼저 연다. */
export async function clickRibbon(ed, cmdId, tabId) {
  if (tabId) await openRibbonTab(ed, tabId);
  const box = await ed.page.evaluate((id, tabId) => {
    const root = tabId ? document.getElementById(`dg-rpanel-${tabId}`) ?? document : document;
    const el = [...root.querySelectorAll(`[data-cmd="${id}"]`)].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: el.disabled || el.getAttribute('aria-disabled') === 'true' };
  }, cmdId, tabId ?? null);
  if (!box) throw new Error(`리본 단추가 보이지 않음: ${cmdId}`);
  if (box.disabled) throw new Error(`리본 단추가 꺼져 있음: ${cmdId}`);
  await ed.page.mouse.click(box.x, box.y);
  await sleep(200);
}

/** 리본 '표' 단추 → 격자에서 rows×cols 를 골라 누른다. */
export async function insertTableGrid(ed, rows, cols) {
  const { page } = ed;
  await clickRibbon(ed, 'table:create', 'insert');
  const cell = await page.waitForFunction((r, c) => {
    const el = document.querySelector(`div[data-row="${r}"][data-col="${c}"]`);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return b.width > 0 ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : null;
  }, { timeout: 5000 }, rows - 1, cols - 1).then((h) => h.jsonValue());
  await page.mouse.move(cell.x - 3, cell.y - 3);
  await page.mouse.move(cell.x, cell.y);
  await page.mouse.click(cell.x, cell.y);
  await sleep(400);
  await ed.alive(`표 ${rows}×${cols} 넣기`);
}

export async function runCommand(ed, id, params) {
  return ed.page.evaluate((id, params) => window.rhwpStudio.automation.execute(id, params ?? {}, { allowDialog: true }), id, params ?? null);
}

/** 떠 있는 창·차림표·팝업 목록(보이는 것만). */
export async function openOverlays(ed) {
  return ed.page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    const sels = ['.modal-overlay', '.dialog-wrap', '.dg-popup', '.context-menu', '[role="dialog"]', '[role="menu"]', '.dg-palette', '.cp-overlay', '.find-dialog', '.compare-dialog', '.dg-modal', '.shape-picker', '.bullet-popup'];
    const out = [];
    const seen = new Set();
    for (const s of sels) {
      for (const el of document.querySelectorAll(s)) {
        if (!vis(el)) continue;
        // 겉(오버레이)과 속(창)이 둘 다 걸리면 하나로 센다
        if ([...seen].some((x) => x.contains(el) || el.contains(x))) continue;
        seen.add(el);
        out.push({ sel: s, title: (el.querySelector('.dialog-title')?.textContent ?? el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40) });
      }
    }
    return out;
  });
}

/** 떠 있는 창·차림표를 Esc 로 닫는다(최대 3번). 닫혔으면 true. */
export async function closeAllOverlays(ed) {
  for (let i = 0; i < 3; i++) {
    const o = await openOverlays(ed);
    if (!o.length) return true;
    await ed.page.keyboard.press('Escape');
    await sleep(200);
  }
  return (await openOverlays(ed)).length === 0;
}

export async function shot(ed, name) {
  return ed.screenshot(path.join(SHOTS, `${name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.png`));
}

export async function exportTo(ed, file, format = 'hwp') {
  const b64 = await inPage(ed, (ih, wasm, fmt) => {
    const bytes = fmt === 'hwpx' ? wasm.exportHwpx() : wasm.exportHwp();
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }, format);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.from(b64, 'base64'));
  return file;
}

export async function saveAndReopen(ed, name, format = 'hwp') {
  const file = path.join(OUT_DIR, `${name}.${format}`);
  await exportTo(ed, file, format);
  await ed.openDocument(file);
  await waitFor(() => inPage(ed, (ih) => !!ih), 30_000, '입력 처리기');
  return file;
}

/** 공통 실행기 — run.mjs 가 쓴다. */
export async function runTests(tests, { area = 'layout', filters = [] } = {}) {
  const selected = filters.length ? tests.filter((t) => filters.some((w) => t.name.includes(w) || t.file?.includes(w))) : tests;
  const env = await setup();
  const results = [];
  try {
    for (const t of selected) {
      const started = Date.now();
      let ed = null;
      try {
        ed = await env.open(t.opts?.open ?? {});
        let timer;
        await Promise.race([
          t.run({ env, ed }),
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`시험 시간 초과(${(t.opts?.timeoutMs ?? 240_000) / 1000}초)`)), t.opts?.timeoutMs ?? 240_000); }),
        ]).finally(() => clearTimeout(timer));
        results.push({ name: t.name, ok: true });
        console.log(`PASS  ${t.name}  (${Date.now() - started}ms)`);
      } catch (e) {
        results.push({ name: t.name, ok: false, err: e });
        console.log(`FAIL  ${t.name}  (${Date.now() - started}ms)\n      ${String(e?.stack ?? e).split('\n').slice(0, 16).join('\n      ')}`);
        try { await ed?.screenshot(path.join(SHOTS, `FAIL-${t.name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.png`)); } catch { /* 멈춤 */ }
      } finally {
        await ed?.close();
      }
    }
  } finally {
    await env.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${area} 영역: ${results.length - failed.length} PASS / ${failed.length} FAIL (전체 ${results.length})`);
  for (const f of failed) console.log(`  FAIL ${f.name}`);
  return failed.length;
}
