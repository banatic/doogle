// 그림 영역 E2E 도우미 — 하네스(lib/harness.mjs) 위에 그림 넣기·고르기·끌기·속성 창 조작을 얹는다.
//
// 엔진 API 는 준비(문서 상태 만들기)와 확인(결과 읽기)에만 쓴다. 동작은 마우스·키보드·파일 고르기로 한다.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  E2E_DIR, launchBrowser, openEditor, sleep, startStudio, waitFor,
} from '../lib/harness.mjs';

export { sleep, waitFor };
export { PUBLIC_SAMPLES as PUBLIC_SAMPLES_DIR } from '../lib/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PORT = Number(process.env.E2E_PORT || 7721);
export const SHOTS = path.join(E2E_DIR, 'screenshots', 'picture');
export const FIXTURES = path.join(os.tmpdir(), 'doogle-e2e-picture-fixtures');

/** 한 번 끌기·한 번 클릭 따위 "동작 하나"가 이보다 오래 메인 스레드를 잡으면 "거의 멈춤"으로 본다. */
export const ACTION_BUDGET_MS = Number(process.env.PICTURE_ACTION_BUDGET_MS || 1000);

// ─── 페이지 안 공통 접근 ───────────────────────────────────

/** 페이지 안에서 초점 문서의 inputHandler / wasm 을 꺼내는 코드 조각(evaluate 함수 안에서 쓴다). */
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

// ─── 열기·준비 ───────────────────────────────────────────

/** 길게 메인 스레드를 잡은 작업(longtask)을 기록한다 — "거의 멈춤" 감지. */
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

/**
 * 데스크톱 셸(doogle-desk) 흉내 — `window.__TAURI_INTERNALS__.invoke` 를 Node 로 잇는다
 * (doogle-agent/eval/probes/desk-files.mjs 와 같은 방식). 파일 명령은 쓰지 않고, 모르는 명령은 null 을 돌려주며 기록한다.
 */
async function installDeskShim(page, calls) {
  await page.exposeFunction('__deskCall', (cmd) => {
    calls.push(cmd);
    if (cmd === 'hub_info') return { error: 'hub 없음(e2e)' };
    if (cmd === 'take_open_requests' || cmd === 'list_templates') return { value: [] };
    if (cmd === 'default_app_status') return { value: { supported: false, exts: [], hint: null } };
    if (cmd === 'plugin:app|version') return { value: '0.0.0-e2e' };
    if (cmd.startsWith('plugin:window|')) return { value: cmd.endsWith('is_maximized') ? false : null };
    return { value: null };
  });
  await page.evaluateOnNewDocument(() => {
    let seq = 0;
    window.__TAURI_INTERNALS__ = {
      transformCallback() { return ++seq; },
      async invoke(cmd) {
        if (cmd === 'plugin:event|listen') return ++seq;
        if (cmd === 'plugin:event|unlisten') return null;
        const r = await window.__deskCall(cmd);
        if (r && typeof r.error === 'string') throw r.error;
        return r ? r.value : null;
      },
    };
  });
}

export async function setup(log = () => {}) {
  const studio = await startStudio({ port: PORT, log });
  let browser;
  try {
    browser = await launchBrowser();
  } catch (e) {
    await studio.stop();
    throw e;
  }
  return {
    studio, browser,
    async open(opts = {}) {
      const deskCalls = [];
      const ed = await openEditor(browser, studio.url, { ...opts, beforeLoad: async (page) => {
        await installLongTaskProbe(page);
        if (opts.desk) await installDeskShim(page, deskCalls);
        if (opts.beforeLoad) await opts.beforeLoad(page);
      } });
      ed.deskCalls = deskCalls;
      return ed;
    },
    async close() {
      await browser.close().catch(() => {});
      await studio.stop().catch(() => {});
    },
  };
}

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

/** 문서 위에 떠 있는 AI 도우미 사이드바를 접는다(리본 오른쪽 끝 단추) — 쪽 오른쪽을 가린다. */
export async function hideSidebar(ed) {
  const open = await ed.page.evaluate(() => { const p = document.getElementById('side-panel-host'); return !!p && !p.hidden; });
  if (!open) return;
  const btn = await ed.page.$('.dg-panel-toggle');
  if (btn) await btn.click();
  await waitFor(() => ed.page.evaluate(() => document.getElementById('side-panel-host')?.hidden !== false), 3000, '사이드바 접힘').catch(() => {});
  await sleep(400);
}

/** 본문 첫 줄 근처를 눌러 캐럿을 둔다(그림 선택 해제). */
export async function clickBody(ed, page = 0, x = 120, y = 110) {
  const p = await pageToClient(ed, page, x, y);
  await ed.page.mouse.click(p.x, p.y);
  await sleep(120);
}

/** 키보드로 글을 친다(영문·숫자). */
export async function typeText(ed, text) {
  await ed.page.keyboard.type(text, { delay: 5 });
  await sleep(100);
}

// ─── 좌표 ─────────────────────────────────────────────

/**
 * 쪽 좌표(px, 배율 1) → 화면(client) 좌표. 그 자리가 보이도록 먼저 스크롤한다.
 */
export async function pageToClient(ed, pageIdx, x, y) {
  return inPage(ed, (ih, wasm, a) => {
    const container = ih.container;
    const sc = container.querySelector('#scroll-content');
    const zoom = ih.viewportManager.getZoom();
    const vs = ih.virtualScroll;
    const top = vs.getPageOffset(a.pageIdx) + a.y * zoom;
    const cRect = container.getBoundingClientRect();
    // 그 점이 보이게 스크롤 (위아래 여유 80px)
    if (top < container.scrollTop + 80 || top > container.scrollTop + container.clientHeight - 80) {
      container.scrollTop = Math.max(0, top - container.clientHeight / 2);
      container.dispatchEvent(new Event('scroll'));
    }
    const r = sc.getBoundingClientRect();
    const left = vs.getPageLeftResolved(a.pageIdx, sc.clientWidth);
    return { x: r.left + left + a.x * zoom, y: r.top + top, zoom, cTop: cRect.top, cBottom: cRect.bottom };
  }, { pageIdx, x, y });
}

/** 문서 영역 중 실제로 보이는 화면 띠(리본·상태 표시줄에 가리지 않은 부분)의 client 좌표. */
export async function visibleBand(ed) {
  return inPage(ed, (ih) => {
    const c = ih.container;
    const r = c.getBoundingClientRect();
    const cs = getComputedStyle(c);
    return { top: r.top + parseFloat(cs.paddingTop), bottom: r.bottom - parseFloat(cs.paddingBottom), left: r.left, right: r.right };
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

/** 그림 가운데를 보이는 띠 가운데로 스크롤한다(손잡이가 화면 밖이면 사용자도 못 잡는다). */
export async function bringIntoView(ed, pic) {
  const band = await visibleBand(ed);
  await scrollPagePointTo(ed, pic.page, pic.y + pic.h / 2, (band.top + band.bottom) / 2);
}

/** 쪽 좌표 → 화면 좌표 (스크롤하지 않는다). */
export async function pageToClientNoScroll(ed, pageIdx, x, y) {
  return inPage(ed, (ih, wasm, a) => {
    const sc = ih.container.querySelector('#scroll-content');
    const zoom = ih.viewportManager.getZoom();
    const r = sc.getBoundingClientRect();
    return { x: r.left + ih.virtualScroll.getPageLeftResolved(a.pageIdx, sc.clientWidth) + a.x * zoom, y: r.top + ih.virtualScroll.getPageOffset(a.pageIdx) + a.y * zoom };
  }, { pageIdx, x, y });
}

/** 키 조합(예: press(ed, 'Control', 'z')). */
export async function press(ed, ...keys) {
  const k = ed.page.keyboard;
  for (const x of keys.slice(0, -1)) await k.down(x);
  await k.press(keys[keys.length - 1]);
  for (const x of keys.slice(0, -1).reverse()) await k.up(x);
  await sleep(120);
}

/** 새 문서 + 글 n 줄. */
export async function docWithLines(ed, n = 8) {
  await newBlank(ed);
  // 줄마다 한 번에 넣는다(CDP Input.insertText) — 글자 하나씩 치면 50줄에 1분이 넘는다
  for (let i = 0; i < n; i++) {
    await ed.page.keyboard.sendCharacter(`Line ${i} hello world text paragraph`);
    await ed.page.keyboard.press('Enter');
  }
  await sleep(250);
}

/** 키보드 초점이 편집기 입력에 있는가. */
export async function editorHasFocus(ed) {
  return inPage(ed, (ih) => document.activeElement === ih.textarea);
}

// ─── 읽기 ─────────────────────────────────────────────

/** 모든 쪽의 그림(image) 배치 목록. */
export async function listPictures(ed) {
  return inPage(ed, (ih, wasm) => {
    const out = [];
    for (let p = 0; p < wasm.pageCount; p++) {
      for (const c of wasm.getPageControlLayout(p).controls) {
        if (c.type !== 'image') continue;
        out.push({ page: p, sec: c.secIdx, ppi: c.paraIdx, ci: c.controlIdx, x: c.x, y: c.y, w: c.w, h: c.h,
          cellPath: c.cellPath, headerFooter: c.headerFooter, wrap: c.wrap });
      }
    }
    return out;
  });
}

/** 선택된 개체 ref (없으면 null). */
export async function selectedRef(ed) {
  return inPage(ed, (ih) => {
    if (!ih.cursor.isInPictureObjectSelection()) return null;
    const r = ih.cursor.getSelectedPictureRef();
    return r ? JSON.parse(JSON.stringify(r)) : null;
  });
}

/** 선택된(또는 주어진) 그림의 속성. */
export async function propsOf(ed, ref) {
  return inPage(ed, (ih, wasm, r) => {
    const ref = r ?? ih.cursor.getSelectedPictureRef();
    if (!ref) return null;
    return JSON.parse(JSON.stringify(ih.getObjectProperties(ref)));
  }, ref ?? null);
}

export async function pageCount(ed) {
  return inPage(ed, (ih, wasm) => wasm.pageCount);
}

/** 문서를 hwp/hwpx 바이트로 내보내 파일로 쓴다. */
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

// ─── 멈춤·느림 감지 ───────────────────────────────────────

/** 지금까지 쌓인 longtask 를 꺼내고 비운다. */
export async function takeLongTasks(ed) {
  return ed.page.evaluate(() => (window.__longTasks ?? []).splice(0));
}

/**
 * 동작 하나를 재며 돌린다: 끝난 뒤 화면 응답(alive), 콘솔 오류, longtask 를 본다.
 * 한 longtask 가 budget 을 넘거나 동작 전체가 wallBudget 을 넘으면 던진다.
 */
export async function act(ed, label, fn, { budget = ACTION_BUDGET_MS, wallBudget = 8000, allowConsole = [] } = {}) {
  await takeLongTasks(ed);
  const t0 = Date.now();
  const ret = await fn();
  await ed.alive(label, 10_000);
  const wall = Date.now() - t0;
  const tasks = await takeLongTasks(ed);
  const worst = tasks.reduce((m, t) => Math.max(m, t.dur), 0);
  const errs = ed.takeConsoleErrors().filter((e) => !allowConsole.some((re) => re.test(e)));
  const rec = { label, wall, worst: Math.round(worst) };
  (ed.__timings ??= []).push(rec);
  if (errs.length) throw new Error(`콘솔 오류 — ${label}:\n  ${errs.join('\n  ')}`);
  if (worst > budget) throw new Error(`거의 멈춤 — ${label}: 메인 스레드를 ${Math.round(worst)}ms 잡음(기준 ${budget}ms)`);
  if (wall > wallBudget) throw new Error(`느림 — ${label}: ${wall}ms(기준 ${wallBudget}ms)`);
  return ret;
}

// ─── 그림 넣기 ─────────────────────────────────────────

/** 리본 [그림] → 파일 고르기 → 배치 모드. */
export async function pickImageFromRibbon(ed, file) {
  const { page } = ed;
  await openRibbonTab(ed, 'insert');
  const [chooser] = await Promise.all([
    page.waitForFileChooser({ timeout: 10_000 }),
    page.click('#dg-rpanel-insert [data-cmd="insert:image"]'),
  ]);
  await chooser.accept([file]);
  await waitFor(() => inPage(ed, (ih) => !!ih.imagePlacementMode), 15_000, '그림 배치 모드');
}

export async function openRibbonTab(ed, id) {
  const { page } = ed;
  const sel = `#dg-tab-${id}`;
  await page.waitForSelector(sel, { visible: true, timeout: 5000 });
  const selected = await page.$eval(sel, (b) => b.getAttribute('aria-selected') === 'true');
  if (!selected) await page.click(sel);
  await page.waitForSelector(`#dg-rpanel-${id} [data-cmd="insert:image"]`, { visible: true, timeout: 5000 }).catch(() => {});
  await sleep(150);
}

/**
 * 리본으로 그림을 넣는다. at = {page,x,y} 쪽 좌표를 한 번 누르면 원본 크기로,
 * dragTo 가 있으면 그 사각형 크기로 넣는다. 넣은 뒤 새로 생긴 그림을 돌려준다.
 */
export async function insertImageViaRibbon(ed, file, at = { page: 0, x: 120, y: 120 }, dragTo = null) {
  const before = await listPictures(ed);
  await pickImageFromRibbon(ed, file);
  const a = await pageToClient(ed, at.page, at.x, at.y);
  const { mouse } = ed.page;
  await mouse.move(a.x, a.y);
  await mouse.down();
  if (dragTo) {
    const b = await pageToClient(ed, at.page, dragTo.x, dragTo.y);
    await mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
    await mouse.move(b.x, b.y, { steps: 4 });
  }
  await mouse.up();
  await waitFor(async () => (await listPictures(ed)).length > before.length, 20_000, '그림이 문서에 생김');
  const after = await listPictures(ed);
  return after.find((p) => !before.some((q) => q.sec === p.sec && q.ppi === p.ppi && q.ci === p.ci && JSON.stringify(q.cellPath) === JSON.stringify(p.cellPath))) ?? after[after.length - 1];
}

/** 클립보드 붙여 넣기(이미지 파일 항목)를 편집기 입력에 흘려 넣는다. */
export async function pasteImage(ed, file, mime) {
  const b64 = (await fs.readFile(file)).toString('base64');
  await ed.page.evaluate(async (data, type, name) => {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const f = new File([bytes], name, { type });
    const dt = new DataTransfer();
    dt.items.add(f);
    const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.querySelector('textarea');
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    target.dispatchEvent(ev);
  }, b64, mime, path.basename(file));
}

/** 파일을 화면 좌표에 끌어다 놓는다(dragenter/dragover/drop). */
export async function dropFile(ed, file, mime, clientX, clientY) {
  const b64 = (await fs.readFile(file)).toString('base64');
  await ed.page.evaluate(async (data, type, name, x, y) => {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const f = new File([bytes], name, { type });
    const dt = new DataTransfer();
    dt.items.add(f);
    const target = document.elementFromPoint(x, y);
    for (const t of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true, clientX: x, clientY: y }));
    }
  }, b64, mime, path.basename(file), clientX, clientY);
}

// ─── 고르기·끌기 ───────────────────────────────────────

/** 그림 가운데(또는 rel 비율 위치)를 눌러 고른다. */
export async function clickPicture(ed, pic, rel = { x: 0.5, y: 0.5 }) {
  const p = await pageToClient(ed, pic.page, pic.x + pic.w * rel.x, pic.y + pic.h * rel.y);
  await ed.page.mouse.click(p.x, p.y);
  await sleep(150);
  return p;
}

/** 쪽 좌표 (fromPage,x,y) 에서 화면 픽셀 (dx,dy) 만큼 끈다. 각 단계 사이 한 프레임을 쉰다. */
export async function dragBy(ed, from, dx, dy, steps = 10) {
  const a = await pageToClient(ed, from.page, from.x, from.y);
  const { mouse } = ed.page;
  await assertEditorAt(ed, a.x, a.y, '끌기 시작점');
  await mouse.move(a.x, a.y);
  await mouse.down();
  for (let i = 1; i <= steps; i++) {
    await mouse.move(a.x + (dx * i) / steps, a.y + (dy * i) / steps);
    await ed.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
  }
  await mouse.up();
  await sleep(150);
}

/** 화면 좌표 아래가 편집 화면(스크롤 영역)인지 — 알림·창이 가리면 무엇이 가렸는지 던진다. */
export async function assertEditorAt(ed, x, y, what) {
  const r = await inPage(ed, (ih, wasm, a) => {
    const el = document.elementFromPoint(a.x, a.y);
    if (!el) return '(없음)';
    if (ih.container.contains(el)) return null;
    return `${el.tagName}.${el.className}`.slice(0, 120) + ' / ' + (el.textContent ?? '').trim().slice(0, 60);
  }, { x, y });
  if (r) throw new Error(`${what} (${Math.round(x)},${Math.round(y)}) 를 다른 요소가 가림: ${r}`);
}

/** 선택 핸들의 화면 좌표(dir: nw,n,ne,e,se,s,sw,w,rotate). */
export async function handlePoint(ed, dir) {
  return inPage(ed, (ih, wasm, d) => {
    const r = ih.pictureObjectRenderer;
    const h = r?.handles?.find((x) => x.dir === d);
    if (!h) return null;
    // 핸들 중심은 #scroll-content 기준 좌표다
    const sc = ih.container.querySelector('#scroll-content');
    const b = sc.getBoundingClientRect();
    return { x: b.left + h.cx, y: b.top + h.cy };
  }, dir);
}

// ─── 속성 창 ───────────────────────────────────────────

/** 오른쪽 단추 메뉴 → "개체 속성" 으로 속성 창을 연다. */
export async function openPropsDialogByContextMenu(ed, pic) {
  const p = await pageToClient(ed, pic.page, pic.x + pic.w / 2, pic.y + pic.h / 2);
  await ed.page.mouse.click(p.x, p.y, { button: 'right' });
  const sel = '.context-menu .md-item[data-cmd="insert:picture-props"]:not(.disabled)';
  const item = await ed.page.waitForSelector(sel, { visible: true, timeout: 3000 }).catch(() => null);
  if (!item) {
    const menu = await ed.page.evaluate(() => document.querySelector('.context-menu')?.textContent ?? '(메뉴 없음)');
    throw new Error(`오른쪽 단추 메뉴에 "개체 속성" 이 없습니다: ${menu}`);
  }
  await item.click();
  await ed.page.waitForSelector('.pp-dialog', { visible: true, timeout: 5000 });
  await sleep(100);
}

/** 그림을 두 번 눌러 속성 창을 연다(한컴: 그림 두 번 누르기 = 개체 속성). */
export async function openPropsDialogByDblClick(ed, pic) {
  const p = await pageToClient(ed, pic.page, pic.x + pic.w / 2, pic.y + pic.h / 2);
  await ed.page.mouse.click(p.x, p.y, { count: 2 });
  await ed.page.waitForSelector('.pp-dialog', { visible: true, timeout: 5000 });
  await sleep(100);
}

export async function dialogOpen(ed) {
  return ed.page.evaluate(() => !!document.querySelector('.pp-dialog') && !!document.querySelector('.pp-dialog').offsetParent);
}

/** 속성 창 탭 고르기(라벨 일부). */
export async function dialogTab(ed, label) {
  await ed.page.evaluate((l) => {
    const t = [...document.querySelectorAll('.pp-dialog .dialog-tab')].find((x) => x.textContent?.includes(l));
    if (!t) throw new Error(`탭 없음: ${l}`);
    t.click();
  }, label);
  await sleep(60);
}

/** 속성 창의 라벨 옆 입력 칸에 값 넣기 — 칸을 세 번 눌러 고르고 친다. */
export async function dialogSetInput(ed, selector, value) {
  const h = await ed.page.$(selector);
  if (!h) throw new Error(`속성 창 입력 칸 없음: ${selector}`);
  await h.click({ clickCount: 3 });
  await h.evaluate((el) => el.select?.());
  await ed.page.keyboard.press('Backspace');
  await ed.page.keyboard.type(String(value));
  await ed.page.keyboard.press('Tab');
}

/**
 * 속성 창 칸에 시험용 표식(data-e2e)을 붙인다 — 칸에 id 가 없어서 구조·라벨로 찾는다.
 * width,height,sizeFixed,keepRatio,treatAsChar,wrap-<값>,horzRel,horzAlign,horzOffset,
 * vertRel,vertAlign,vertOffset,restrictInPage,allowOverlap,rotation,horzFlip,vertFlip,
 * marginL/T/R/B, caption-<0..8>, captionSize, captionGap, scaleX, scaleY, cropL/T/R/B, padL/T/R/B,
 * brightness, contrast, transparency, effect-<값>
 */
export async function markDialog(ed) {
  return ed.page.evaluate(() => {
    const dlg = document.querySelector('.pp-dialog');
    if (!dlg) throw new Error('속성 창이 없습니다');
    const mark = (el, name) => { if (el) el.setAttribute('data-e2e', name); };
    const panel = (id) => dlg.querySelector(`.dialog-tab-panel[data-tab="${id}"]`);
    const cb = (root, re) => [...root.querySelectorAll('label.dialog-checkbox')].find((l) => re.test(l.textContent))?.querySelector('input');
    const basic = panel('basic');
    const fss = basic.querySelectorAll('fieldset');
    const sizeInputs = fss[0].querySelectorAll('input.dialog-input');
    mark(sizeInputs[0], 'width'); mark(sizeInputs[1], 'height');
    mark(cb(basic, /크기 고정/), 'sizeFixed');
    mark(cb(basic, /비율 유지/), 'keepRatio');
    mark(cb(basic, /글자처럼 취급/), 'treatAsChar');
    mark(cb(basic, /쪽 영역 안으로/), 'restrictInPage');
    mark(cb(basic, /서로 겹침/), 'allowOverlap');
    const wraps = ['TopAndBottom', 'Square', 'Tight', 'BehindText', 'InFrontOfText'];
    [...basic.querySelectorAll('.pp-wrap-btn')].forEach((b, i) => mark(b, `wrap-${wraps[i]}`));
    const rows = [...basic.querySelectorAll('.pp-pos-detail')];
    const h = rows[1], v = rows[2];
    mark(h.querySelectorAll('select')[0], 'horzRel'); mark(h.querySelectorAll('select')[1], 'horzAlign'); mark(h.querySelector('input'), 'horzOffset');
    mark(v.querySelectorAll('select')[0], 'vertRel'); mark(v.querySelectorAll('select')[1], 'vertAlign'); mark(v.querySelector('input'), 'vertOffset');
    const rotIn = fss[2]?.querySelector('input.dialog-input');
    mark(rotIn, 'rotation');
    const flips = fss[2]?.querySelectorAll('input[type="checkbox"]') ?? [];
    mark(flips[0], 'horzFlip'); mark(flips[1], 'vertFlip');
    const margin = panel('margin');
    if (margin) {
      const ins = margin.querySelectorAll('fieldset')[0].querySelectorAll('input.dialog-input');
      // 순서: 왼쪽, 위쪽, 오른쪽, 아래쪽
      mark(ins[0], 'marginL'); mark(ins[1], 'marginT'); mark(ins[2], 'marginR'); mark(ins[3], 'marginB');
      [...margin.querySelectorAll('.pp-caption-btn')].forEach((b, i) => mark(b, `caption-${i}`));
      const capIns = margin.querySelectorAll('.pp-caption-attrs input.dialog-input');
      mark(capIns[0], 'captionSize'); mark(capIns[1], 'captionGap');
    }
    const pic = panel('picture');
    if (pic) {
      const ins = [...pic.querySelectorAll('input')];
      // 그림 탭은 아래에서 별도로 이름을 붙인다 — 라벨 없는 칸이 많아 순서로 본다
      const nums = ins.filter((i) => i.type === 'number' || i.classList.contains('dialog-input'));
      pic.setAttribute('data-e2e-count', String(nums.length));
      nums.forEach((n, i) => n.setAttribute('data-e2e-pic', String(i)));
      [...pic.querySelectorAll('input[type="radio"]')].forEach((r) => mark(r, `effect-${r.value}`));
    }
    return [...dlg.querySelectorAll('[data-e2e]')].map((x) => x.getAttribute('data-e2e'));
  });
}

/** 표식 붙은 칸: 입력은 값으로 바꾸고, 체크는 원하는 상태가 되게 누르고, 고르기는 값을 고른다. */
export async function dialogSet(ed, name, value) {
  const sel = `.pp-dialog [data-e2e="${name}"]`;
  const info = await ed.page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    return { tag: el.tagName, type: el.type, checked: el.checked, disabled: el.disabled, visible: !!el.offsetParent };
  }, sel);
  if (!info) throw new Error(`속성 창 칸 없음: ${name}`);
  if (info.disabled) throw new Error(`속성 창 칸이 꺼져 있음: ${name}`);
  if (info.tag === 'SELECT') {
    await ed.page.select(sel, String(value));
  } else if (info.type === 'checkbox' || info.type === 'radio') {
    if (info.checked !== !!value) await ed.page.click(sel);
  } else if (info.tag === 'BUTTON') {
    await ed.page.click(sel);
  } else {
    await dialogSetInput(ed, sel, value);
  }
  await sleep(40);
}

export async function dialogGet(ed, name) {
  return ed.page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return undefined;
    if (el.type === 'checkbox' || el.type === 'radio') return el.checked;
    if (el.tagName === 'BUTTON') return el.classList.contains('active');
    return el.value;
  }, `.pp-dialog [data-e2e="${name}"]`);
}

export async function dialogOk(ed) {
  await ed.page.evaluate(() => {
    const b = document.querySelector('.pp-dialog .dialog-btn-primary');
    if (!b) throw new Error('확인 단추 없음');
  });
  await ed.page.click('.pp-dialog .dialog-btn-primary');
  await sleep(200);
}

export async function dialogCancel(ed) {
  await ed.page.click('.pp-dialog .cs-right-col .dialog-btn:not(.dialog-btn-primary)');
  await sleep(150);
}

// ─── 준비물(그림 파일) ───────────────────────────────────

/** 시험용 그림 파일을 만든다(한 번만). png/jpg/gif/bmp/webp, 아주 큰 jpg/png, 세로로 긴 png. */
export async function ensureFixtures(browser) {
  const want = ['small.png', 'small.jpg', 'small.gif', 'small.bmp', 'small.webp', 'huge.jpg', 'huge.png', 'tall.png', 'alpha.png'];
  await fs.mkdir(FIXTURES, { recursive: true });
  const missing = [];
  for (const n of want) { try { await fs.access(path.join(FIXTURES, n)); } catch { missing.push(n); } }
  if (missing.length === 0) return fixturePaths();
  await fs.writeFile(path.join(FIXTURES, 'small.gif'), makeGif(160, 100));
  await fs.writeFile(path.join(FIXTURES, 'small.bmp'), makeBmp(200, 120));
  const ctx = await browser.createBrowserContext();
  try {
    const page = await ctx.newPage();
    const make = async (w, h, type, quality, noisy, alpha = false) => page.evaluate(async (w, h, type, quality, noisy, alpha) => {
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d');
      if (!alpha) {
        const grad = g.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, '#2a6'); grad.addColorStop(0.5, '#fd3'); grad.addColorStop(1, '#36c');
        g.fillStyle = grad; g.fillRect(0, 0, w, h);
      }
      g.fillStyle = 'rgba(200,30,30,0.8)';
      g.beginPath(); g.arc(w / 2, h / 2, Math.min(w, h) / 3, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#000'; g.font = `${Math.round(h / 6)}px sans-serif`; g.fillText('E2E', w * 0.1, h * 0.3);
      if (noisy) {
        const img = g.getImageData(0, 0, w, h);
        let s = 12345;
        for (let i = 0; i < img.data.length; i += 4) {
          s = (s * 1103515245 + 12345) & 0x7fffffff;
          const n = (s % 64) - 32;
          img.data[i] += n; img.data[i + 1] -= n; img.data[i + 2] += n >> 1;
        }
        g.putImageData(img, 0, 0);
      }
      const blob = await c.convertToBlob({ type, quality });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let str = '';
      for (let i = 0; i < buf.length; i += 0x8000) str += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return btoa(str);
    }, w, h, type, quality, noisy, alpha);
    const put = async (name, b64) => fs.writeFile(path.join(FIXTURES, name), Buffer.from(b64, 'base64'));
    await put('small.png', await make(240, 160, 'image/png', 1, false));
    await put('small.jpg', await make(320, 200, 'image/jpeg', 0.9, false));
    await put('small.webp', await make(200, 140, 'image/webp', 0.9, false));
    await put('alpha.png', await make(200, 200, 'image/png', 1, false, true));
    await put('tall.png', await make(400, 4000, 'image/png', 1, false));
    await put('huge.png', await make(6000, 4000, 'image/png', 1, false));
    await put('huge.jpg', await make(6000, 4000, 'image/jpeg', 0.95, true));
  } finally {
    await ctx.close().catch(() => {});
  }
  return fixturePaths();
}

function fixturePaths() {
  const f = (n) => path.join(FIXTURES, n);
  return {
    png: f('small.png'), jpg: f('small.jpg'), gif: f('small.gif'), bmp: f('small.bmp'), webp: f('small.webp'),
    hugeJpg: f('huge.jpg'), hugePng: f('huge.png'), tallPng: f('tall.png'), alphaPng: f('alpha.png'),
  };
}

/** 24비트 BMP. */
function makeBmp(w, h) {
  const rowSize = Math.ceil((w * 3) / 4) * 4;
  const size = 54 + rowSize * h;
  const b = Buffer.alloc(size);
  b.write('BM', 0); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14); b.writeInt32LE(w, 18); b.writeInt32LE(h, 22);
  b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.writeUInt32LE(rowSize * h, 34);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = 54 + y * rowSize + x * 3;
      b[o] = (x * 255 / w) | 0; b[o + 1] = (y * 255 / h) | 0; b[o + 2] = ((x + y) % 64) * 4;
    }
  }
  return b;
}

/** 256색 GIF — LZW 표가 자라지 않게 일정 간격마다 Clear 코드를 넣는다(9비트 고정). */
function makeGif(w, h) {
  const parts = [];
  const hdr = Buffer.alloc(13);
  hdr.write('GIF89a', 0); hdr.writeUInt16LE(w, 6); hdr.writeUInt16LE(h, 8);
  hdr[10] = 0xf7; hdr[11] = 0; hdr[12] = 0; // 전역 색표 256색
  parts.push(hdr);
  const pal = Buffer.alloc(768);
  for (let i = 0; i < 256; i++) { pal[i * 3] = (i & 0xe0); pal[i * 3 + 1] = (i & 0x1c) << 3; pal[i * 3 + 2] = (i & 0x03) << 6; }
  parts.push(pal);
  const desc = Buffer.alloc(10);
  desc[0] = 0x2c; desc.writeUInt16LE(w, 5); desc.writeUInt16LE(h, 7); desc[9] = 0;
  parts.push(desc);
  parts.push(Buffer.from([8])); // LZW 최소 코드 크기
  // 9비트 코드열
  const codes = [];
  const CLEAR = 256, END = 257;
  let n = 0;
  codes.push(CLEAR);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      codes.push(((x * 8 / w) | 0) << 5 | ((y * 8 / h) | 0) << 2 | ((x + y) & 3));
      if (++n === 250) { codes.push(CLEAR); n = 0; }
    }
  }
  codes.push(END);
  const bytes = [];
  let acc = 0, bits = 0;
  for (const c of codes) {
    acc |= c << bits; bits += 9;
    while (bits >= 8) { bytes.push(acc & 0xff); acc >>>= 8; bits -= 8; }
  }
  if (bits > 0) bytes.push(acc & 0xff);
  for (let i = 0; i < bytes.length; i += 255) {
    const chunk = bytes.slice(i, i + 255);
    parts.push(Buffer.from([chunk.length, ...chunk]));
  }
  parts.push(Buffer.from([0, 0x3b]));
  return Buffer.concat(parts);
}

// ─── 시험 틀 ───────────────────────────────────────────

/**
 * 시험 하나: { name, run(ctx) }. ctx = { env, ed, fx, shot(name) }.
 * run.mjs 가 env(서버·브라우저)를 공유하고, 시험마다 새 편집기 화면을 연다.
 */
export function defineTest(name, run, opts = {}) {
  return { name, run, opts };
}

export function assert(cond, msg) {
  if (!cond) throw new Error(`확인 실패: ${msg}`);
}

export function near(a, b, tol, msg) {
  if (Math.abs(a - b) > tol) throw new Error(`확인 실패: ${msg} — ${a} ≉ ${b} (허용 ${tol})`);
}

export { here };
