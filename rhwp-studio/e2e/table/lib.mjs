// 표 영역 E2E 도우미 — 하네스(lib/harness.mjs) 위에 표 시험이 같이 쓰는 준비·확인 함수를 둔다.
//
// 원칙(README): 사용자 동작은 마우스·키보드·리본 단추로 몰고, 엔진 API 는 준비와 확인에만 쓴다.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  startStudio, launchBrowser, openEditor, sleep, waitFor, PUBLIC_SAMPLES, REPO_ROOT, E2E_DIR,
} from '../lib/harness.mjs';

export { sleep, waitFor, PUBLIC_SAMPLES, REPO_ROOT };
export const PORT = Number(process.env.E2E_PORT || 7723);
const here = path.dirname(fileURLToPath(import.meta.url));
export const SHOT_DIR = path.join(E2E_DIR, 'screenshots', 'table');
// 저장 시험 산출물 — screenshots/ 아래라 git 이 무시한다
export const OUT_DIR = path.join(E2E_DIR, 'screenshots', 'table', 'saved');

/** 실패를 모은다 — 한 시험 안에서 확인 여러 개를 다 돌려 보고 마지막에 한꺼번에 던진다. */
export class Checks {
  constructor(name) { this.name = name; this.fails = []; this.notes = []; }
  ok(cond, msg) { if (!cond) this.fails.push(msg); return !!cond; }
  eq(actual, expected, msg) {
    const a = JSON.stringify(actual); const e = JSON.stringify(expected);
    if (a !== e) this.fails.push(`${msg}: 기대 ${e}, 실제 ${a}`);
    return a === e;
  }
  note(msg) { this.notes.push(msg); }
  done() { if (this.fails.length) throw new Error(`${this.fails.length}건 실패\n  - ${this.fails.join('\n  - ')}`); }
}

/**
 * 시험 하나를 돌리는 틀. 서버·브라우저는 run.mjs 가 하나 띄워 넘긴다(env.browser, env.url).
 * 시험마다 새 화면(openEditor)을 연다.
 */
export async function withEditor(env, fn, opts = {}) {
  const ed = await openEditor(env.browser, env.url, {
    ...opts,
    beforeLoad: async (page) => {
      // 문서 탭(docHub) 모드에서는 초점 세션의 입력 처리기·엔진을 본다.
      await page.evaluateOnNewDocument(() => {
        Object.defineProperty(window, '__IH', { get() { return window.__docHub?.focused?.engine?.inputHandler ?? window.__inputHandler; } });
        Object.defineProperty(window, '__W', { get() { return window.__docHub?.focused?.wasm ?? window.__wasm; } });
      });
      if (opts.beforeLoad) await opts.beforeLoad(page);
    },
  });
  try {
    return await fn(ed);
  } finally {
    await ed.close();
  }
}

/** 단독 실행용 — run.mjs 없이 시험 파일 하나를 돌릴 때. */
export async function standalone(tests) {
  const env = await startEnv();
  let failed = 0;
  try {
    for (const t of tests) {
      const r = await runOne(env, t);
      if (!r.ok) failed++;
    }
  } finally { await env.stop(); }
  process.exit(failed ? 1 : 0);
}

export async function startEnv() {
  const studio = await startStudio({ port: PORT });
  const browser = await launchBrowser();
  return {
    url: studio.url, browser,
    stop: async () => { await browser.close().catch(() => {}); await studio.stop(); },
  };
}

export async function runOne(env, t, { timeoutMs = 180_000 } = {}) {
  const started = Date.now();
  let timer;
  try {
    await Promise.race([
      t.run(env),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`시험 시간 초과 ${timeoutMs}ms`)), timeoutMs); }),
    ]);
    console.log(`PASS ${t.name} (${Date.now() - started}ms)`);
    return { ok: true, name: t.name };
  } catch (e) {
    console.log(`FAIL ${t.name} (${Date.now() - started}ms)\n  ${String(e?.stack ?? e).split('\n').slice(0, 12).join('\n  ')}`);
    return { ok: false, name: t.name, error: String(e?.message ?? e) };
  } finally { clearTimeout(timer); }
}

// ─── 준비 ───────────────────────────────────────────────

/** 새 빈 문서 — 시작 화면의 "빈 문서" 카드를 누른다(없으면 Alt+N). */
export async function newBlankDoc(ed) {
  const { page } = ed;
  const btn = await page.evaluate(() => {
    const el = document.querySelector('.dg-ce-primary');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  });
  if (btn) await page.mouse.click(btn.x, btn.y);
  else await page.evaluate(() => window.rhwpStudio.automation.execute('file:new-doc'));
  await waitFor(() => page.evaluate(() => !!window.__IH && document.querySelectorAll('#scroll-container canvas').length > 0), 30_000, '빈 문서 열림');
  await sleep(600);
  await focusEditor(ed);
  await ed.alive('빈 문서 열기');
}

/** 편집 입력(textarea)에 초점을 준다. */
export async function focusEditor(ed) {
  await ed.page.evaluate(() => window.__IH?.textarea?.focus());
}

/** 문서를 연다(파일 고르기). 견본 이름이면 public/samples 아래에서 찾는다. */
export async function openSample(ed, file) {
  const p = path.isAbsolute(file) ? file : path.join(PUBLIC_SAMPLES, file);
  await ed.openDocument(p);
  await waitFor(() => ed.page.evaluate(() => !!window.__IH), 30_000, '입력 처리기');
  await focusEditor(ed);
}

// ─── 읽기(확인) ─────────────────────────────────────────

export async function cursor(ed) {
  return ed.page.evaluate(() => {
    const ih = window.__IH;
    const p = ih.getCursorPosition();
    return JSON.parse(JSON.stringify(p));
  });
}

export async function editorState(ed) {
  return ed.page.evaluate(() => {
    const ih = window.__IH;
    const pos = ih.getCursorPosition();
    return {
      pos: JSON.parse(JSON.stringify(pos)),
      cellSel: ih.isInCellSelectionMode?.() ?? false,
      range: ih.getSelectedCellRange?.() ?? null,
      tableObj: ih.isInTableObjectSelection?.() ?? false,
      tableRef: ih.getSelectedTableRef?.() ?? null,
      dirty: window.__documentState?.isDirty?.() ?? null,
      pages: window.__W.pageCount,
    };
  });
}

/** 본문(구역 0)의 표 목록 — [{para, ci, rows, cols, cells}] */
export async function bodyTables(ed, sec = 0) {
  return ed.page.evaluate((sec) => {
    const w = window.__W;
    const out = [];
    const n = w.getParagraphCount(sec);
    for (let p = 0; p < n; p++) {
      for (let ci = 0; ci < 8; ci++) {
        try {
          const d = w.getTableDimensions(sec, p, ci);
          if (d && d.rowCount) out.push({ para: p, ci, rows: d.rowCount, cols: d.colCount, cells: d.cellCount });
        } catch { /* 표 아님 */ }
      }
    }
    return out;
  }, sec);
}

/** 표 한 개의 칸 글자 전부 — 칸 번호 순 [{row,col,rs,cs,text}] */
export async function tableCells(ed, sec, ppi, ci) {
  return ed.page.evaluate((sec, ppi, ci) => {
    const w = window.__W;
    const d = w.getTableDimensions(sec, ppi, ci);
    const out = [];
    for (let c = 0; c < d.cellCount; c++) {
      const info = w.getCellInfo(sec, ppi, ci, c);
      const np = w.getCellParagraphCount(sec, ppi, ci, c);
      const paras = [];
      for (let k = 0; k < np; k++) {
        const len = w.getCellParagraphLength(sec, ppi, ci, c, k);
        paras.push(len ? w.getTextInCell(sec, ppi, ci, c, k, 0, len) : '');
      }
      out.push({ row: info.row, col: info.col, rs: info.rowSpan, cs: info.colSpan, text: paras.join('\n') });
    }
    return out;
  }, sec, ppi, ci);
}

/** 경로로 가리킨 표(안쪽 표 포함) 크기 */
export async function tableDimsByPath(ed, sec, ppi, pathArr) {
  return ed.page.evaluate((sec, ppi, p) => window.__W.getTableDimensionsByPath(sec, ppi, JSON.stringify(p)), sec, ppi, pathArr);
}

/** 구조 지문 — 저장 전후 비교용(표 크기와 칸 글자). */
export async function docFingerprint(ed) {
  return ed.page.evaluate(() => {
    const w = window.__W;
    const secs = w.getSectionCount();
    const res = [];
    for (let s = 0; s < secs; s++) {
      const n = w.getParagraphCount(s);
      for (let p = 0; p < n; p++) {
        for (let ci = 0; ci < 8; ci++) {
          let d;
          try { d = w.getTableDimensions(s, p, ci); } catch { continue; }
          if (!d || !d.rowCount) continue;
          const cells = [];
          for (let c = 0; c < d.cellCount; c++) {
            const info = w.getCellInfo(s, p, ci, c);
            const np = w.getCellParagraphCount(s, p, ci, c);
            const txt = [];
            for (let k = 0; k < np; k++) {
              const len = w.getCellParagraphLength(s, p, ci, c, k);
              txt.push(len ? w.getTextInCell(s, p, ci, c, k, 0, len) : '');
            }
            cells.push(`${info.row},${info.col},${info.rowSpan},${info.colSpan}:${txt.join('|')}`);
          }
          res.push({ s, p, ci, rows: d.rowCount, cols: d.colCount, cells });
        }
      }
    }
    return res;
  });
}

// ─── 동작 ───────────────────────────────────────────────

/** 리본 단추(data-cmd)를 마우스로 누른다. 필요하면 그 탭을 먼저 연다. */
export async function clickRibbon(ed, cmdId, { tab } = {}) {
  const { page } = ed;
  if (tab) await clickRibbonTab(ed, tab);
  const box = await page.evaluate((id) => {
    const els = [...document.querySelectorAll(`[data-cmd="${id}"]`)];
    const el = els.find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: el.disabled || el.getAttribute('aria-disabled') === 'true' };
  }, cmdId);
  if (!box) throw new Error(`리본 단추가 보이지 않음: ${cmdId}`);
  if (box.disabled) throw new Error(`리본 단추가 꺼져 있음: ${cmdId}`);
  await page.mouse.click(box.x, box.y);
  await sleep(150);
}

/** 리본 탭(글자)을 누른다. */
export async function clickRibbonTab(ed, label) {
  const { page } = ed;
  const box = await page.evaluate((label) => {
    const el = [...document.querySelectorAll('[role="tab"]')].find((e) => e.textContent?.trim().startsWith(label)
      && e.getBoundingClientRect().width > 0);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);
  if (!box) throw new Error(`리본 탭이 없음: ${label}`);
  await page.mouse.click(box.x, box.y);
  await sleep(150);
}

export async function ribbonEnabled(ed, cmdId) {
  return ed.page.evaluate((id) => {
    const el = [...document.querySelectorAll(`[data-cmd="${id}"]`)][0];
    if (!el) return null;
    return !(el.disabled || el.getAttribute('aria-disabled') === 'true');
  }, cmdId);
}

/** 명령을 dispatcher 로 실행한다(메뉴·리본과 같은 길). 리본에 없는 명령에만 쓴다. */
export async function runCommand(ed, id, params) {
  return ed.page.evaluate((id, params) => window.rhwpStudio.automation.execute(id, params ?? {}, { allowDialog: true }), id, params ?? null);
}

/** 리본 '표' 단추 → 격자에서 rows×cols 를 골라 누른다. */
export async function insertTableByGrid(ed, rows, cols) {
  const { page } = ed;
  await clickRibbon(ed, 'table:create', { tab: '입력' });
  // 격자 팝업: position:fixed z-index 9999 안의 data-row/data-col 칸
  const cell = await page.waitForFunction((r, c) => {
    const el = document.querySelector(`div[data-row="${r}"][data-col="${c}"]`);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return b.width > 0 ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : null;
  }, { timeout: 5000 }, rows - 1, cols - 1).then((h) => h.jsonValue());
  await page.mouse.move(cell.x - 3, cell.y - 3);
  await page.mouse.move(cell.x, cell.y);
  await page.mouse.click(cell.x, cell.y);
  await sleep(300);
  await ed.alive(`표 ${rows}×${cols} 격자 넣기`);
}

/** 리본 '표' → "표 만들기..." 상세 창으로 넣는다. */
export async function insertTableByDialog(ed, rows, cols, { treatAsChar } = {}) {
  const { page } = ed;
  await clickRibbon(ed, 'table:create', { tab: '입력' });
  await page.waitForFunction(() => [...document.querySelectorAll('div')].some((d) => d.textContent?.trim() === '⊞표 만들기...' || d.textContent?.includes('표 만들기')), { timeout: 5000 });
  const footer = await page.evaluate(() => {
    const el = [...document.querySelectorAll('div')].filter((d) => d.childNodes.length === 2 && d.firstChild?.textContent === '⊞')[0];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (!footer) throw new Error('"표 만들기..." 링크를 찾지 못함');
  await page.mouse.click(footer.x, footer.y);
  await page.waitForSelector('.dialog-wrap .dialog-input', { timeout: 5000 });
  const inputs = await page.$$('.dialog-wrap input[type="number"]');
  // 첫째 줄 개수, 둘째 칸 개수 — 칸에 초점을 주고 전부 골라 바꿔 친다
  for (const [inp, v] of [[inputs[0], rows], [inputs[1], cols]]) {
    await inp.focus();
    await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
    await page.keyboard.type(String(v));
    const got = await page.evaluate((e) => e.value, inp);
    if (got !== String(v)) throw new Error(`표 만들기 창 입력이 ${v} 가 아니라 ${got}`);
  }
  if (treatAsChar !== undefined) {
    const chk = await page.$('#tc-treat-as-char');
    const cur = await page.evaluate((e) => e.checked, chk);
    if (cur !== treatAsChar) await chk.click();
  }
  await clickButtonText(ed, '만들기', '.dialog-wrap');
  await sleep(300);
  await ed.alive(`표 ${rows}×${cols} 창으로 넣기`);
}

/** 보이는 단추 중 글자가 같은 것을 마우스로 누른다. */
export async function clickButtonText(ed, text, scope = 'body') {
  const box = await ed.page.evaluate((text, scope) => {
    const root = [...document.querySelectorAll(scope)].pop() ?? document.body;
    const el = [...root.querySelectorAll('button')].reverse().find((b) => b.textContent?.trim() === text && b.getBoundingClientRect().width > 0);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, text, scope);
  if (!box) throw new Error(`단추가 없음: ${text} (${scope})`);
  await ed.page.mouse.click(box.x, box.y);
  await sleep(150);
}

export async function press(ed, key, { times = 1, mods = [] } = {}) {
  const { page } = ed;
  for (let i = 0; i < times; i++) {
    for (const m of mods) await page.keyboard.down(m);
    await page.keyboard.press(key);
    for (const m of [...mods].reverse()) await page.keyboard.up(m);
  }
  await sleep(60);
}

export async function typeText(ed, text) {
  await ed.page.keyboard.type(text, { delay: 5 });
  await sleep(80);
}

/** 한글 조합 — CDP IME 로 글자별 조합 뒤 확정. */
export async function typeHangul(ed, text) {
  const client = await ed.page.createCDPSession();
  try {
    for (const ch of text) {
      await client.send('Input.imeSetComposition', { text: ch, selectionStart: 1, selectionEnd: 1 });
      await sleep(30);
      await client.send('Input.insertText', { text: ch });
      await sleep(30);
    }
  } finally { await client.detach().catch(() => {}); }
  await sleep(100);
}

/** 쪽 좌표(배율 1, px) → 화면 좌표. */
export async function pageToClient(ed, pageIndex, x, y) {
  return ed.page.evaluate((pi, x, y) => {
    const r = window.rhwpStudio.view.pageToContent(pi, x, y);
    const content = document.querySelector('#scroll-container > #scroll-content');
    const cr = content.getBoundingClientRect();
    return { x: cr.left + r.left, y: cr.top + r.top, zoom: r.zoom };
  }, pageIndex, x, y);
}

/** 표 칸 사각형(쪽 좌표) → 화면 좌표 중심. 화면 밖이면 스크롤한다. */
export async function cellClientRect(ed, sec, ppi, ci, cellIdx) {
  const { page } = ed;
  const b = await page.evaluate((sec, ppi, ci, cellIdx) => {
    const w = window.__W;
    const hit = w.getTableCellBboxes(sec, ppi, ci).find((x) => x.cellIdx === cellIdx);
    if (hit) return hit;
    // 쪽을 넘는 표: 쪽 힌트를 주고 찾는다
    for (let pg = 0; pg < w.pageCount; pg++) {
      try {
        const h = w.getTableCellBboxes(sec, ppi, ci, pg).find((x) => x.cellIdx === cellIdx && x.pageIndex === pg);
        if (h) return h;
      } catch { /* 그 쪽에 없음 */ }
    }
    return null;
  }, sec, ppi, ci, cellIdx);
  if (!b) throw new Error(`칸 사각형 없음 ${ppi}/${ci}/${cellIdx}`);
  await scrollPageIntoView(ed, b.pageIndex, b.y, b.h);
  const tl = await pageToClient(ed, b.pageIndex, b.x, b.y);
  const z = tl.zoom;
  return { x: tl.x, y: tl.y, w: b.w * z, h: b.h * z, cx: tl.x + (b.w * z) / 2, cy: tl.y + (b.h * z) / 2, page: b.pageIndex, raw: b };
}

export async function scrollPageIntoView(ed, pageIndex, y = 0, h = 0) {
  await ed.page.evaluate((pi, y, h) => {
    const sc = document.getElementById('scroll-container');
    const r = window.rhwpStudio.view.pageToContent(pi, 0, y);
    const top = r.top; const bottom = top + h * r.zoom;
    if (top < sc.scrollTop + 40 || bottom > sc.scrollTop + sc.clientHeight - 40) {
      sc.scrollTop = Math.max(0, top - sc.clientHeight / 3);
    }
  }, pageIndex, y, h);
  await sleep(250);
}

export async function clickCell(ed, sec, ppi, ci, cellIdx, opts = {}) {
  const r = await cellClientRect(ed, sec, ppi, ci, cellIdx);
  await ed.page.mouse.click(r.x + Math.min(8, r.w / 3), r.cy, opts);
  await sleep(120);
  return r;
}

/** 칸 a 에서 칸 b 로 마우스로 끈다(칸 범위 선택). */
export async function dragCells(ed, sec, ppi, ci, fromCell, toCell) {
  const a = await cellClientRect(ed, sec, ppi, ci, fromCell);
  const b = await cellClientRect(ed, sec, ppi, ci, toCell);
  const m = ed.page.mouse;
  await m.move(a.cx, a.cy);
  await m.down();
  const steps = 8;
  for (let i = 1; i <= steps; i++) await m.move(a.cx + ((b.cx - a.cx) * i) / steps, a.cy + ((b.cy - a.cy) * i) / steps);
  await m.up();
  await sleep(150);
}

/** 시간을 잰다(ms). */
export async function timed(fn) {
  const t0 = Date.now();
  const r = await fn();
  return { ms: Date.now() - t0, r };
}

/** 저장(내보내기) 바이트를 엔진에서 꺼내 파일로 쓴다 — 저장 길의 엔진 직렬화를 확인. */
export async function exportBytes(ed, format /* 'hwp' | 'hwpx' */) {
  const arr = await ed.page.evaluate((format) => {
    const w = window.__W;
    const bytes = format === 'hwpx' ? w.exportHwpx() : w.exportHwp();
    return Array.from(bytes);
  }, format);
  return Buffer.from(arr);
}

export async function saveAndReopen(ed, format, name) {
  const bytes = await exportBytes(ed, format);
  await fs.mkdir(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `${name}.${format}`);
  await fs.writeFile(file, bytes);
  await ed.openDocument(file);
  await waitFor(() => ed.page.evaluate(() => !!window.__IH), 30_000, '입력 처리기');
  return file;
}

export async function shot(ed, name) {
  return ed.screenshot(path.join(SHOT_DIR, `${name}.png`));
}

/** 동작 뒤 공통 확인: 살아 있음 + 콘솔 오류 없음. */
export async function healthy(ed, c, label, budget = 5000) {
  const ms = await ed.alive(label, budget);
  const errs = ed.takeConsoleErrors().filter((e) => !/favicon|Failed to load resource.*(404|hub)|ERR_CONNECTION_REFUSED|WebSocket/i.test(e));
  c.ok(errs.length === 0, `${label}: 콘솔 오류 ${errs.length}건 — ${errs.slice(0, 3).join(' / ')}`);
  return ms;
}

/** 화면 (x,y) 에서 오른쪽 단추 → 차림표에서 명령(data-cmd)을 누른다. 꺼져 있으면 던진다. */
export async function contextMenuCommand(ed, x, y, cmdId) {
  const { page } = ed;
  await page.mouse.click(x, y, { button: 'right' });
  await sleep(200);
  const box = await page.evaluate((id) => {
    const el = document.querySelector(`.context-menu .md-item[data-cmd="${id}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: el.classList.contains('disabled') };
  }, cmdId);
  if (!box) {
    await page.keyboard.press('Escape');
    throw new Error(`차림표에 없음: ${cmdId}`);
  }
  if (box.disabled) {
    await page.keyboard.press('Escape');
    throw new Error(`차림표 항목이 꺼져 있음: ${cmdId}`);
  }
  await page.mouse.click(box.x, box.y);
  await sleep(200);
}

/** 경로 표의 칸 사각형(안쪽 표 포함) → 화면 좌표. path 는 표를 가리키는 경로(마지막 항목의 controlIndex 가 그 표). */
export async function cellClientRectByPath(ed, sec, ppi, pathArr, cellIdx) {
  const b = await ed.page.evaluate((sec, ppi, p, cellIdx) => {
    const bb = window.__W.getTableCellBboxesByPath(sec, ppi, JSON.stringify(p));
    return bb.find((x) => x.cellIdx === cellIdx) ?? null;
  }, sec, ppi, pathArr, cellIdx);
  if (!b) throw new Error(`안쪽 칸 사각형 없음 ${JSON.stringify(pathArr)}/${cellIdx}`);
  await scrollPageIntoView(ed, b.pageIndex, b.y, b.h);
  const tl = await pageToClient(ed, b.pageIndex, b.x, b.y);
  const z = tl.zoom;
  return { x: tl.x, y: tl.y, w: b.w * z, h: b.h * z, cx: tl.x + (b.w * z) / 2, cy: tl.y + (b.h * z) / 2, page: b.pageIndex, raw: b };
}

export async function undo(ed) { await press(ed, 'z', { mods: ['Control'] }); await sleep(150); }
export async function redo(ed) { await press(ed, 'y', { mods: ['Control'] }); await sleep(150); }

/**
 * 키 하나의 지연을 n 번 잰다(누름 → 화면 응답). 기계가 바쁠 때 한 번 튀는 값은 다시 재서,
 * 다시 재도 1초를 넘을 때만 결함으로 본다. 반환 { all, max, median, spikes }.
 */
export async function measureKey(ed, key, n = 6, { type = false, budget = 15000 } = {}) {
  const once = async () => {
    const t0 = Date.now();
    if (type) await ed.page.keyboard.type(key); else await ed.page.keyboard.press(key);
    await ed.alive(`${key} 지연`, budget);
    return Date.now() - t0;
  };
  const all = [];
  for (let i = 0; i < n; i++) all.push(await once());
  const spikes = all.filter((x) => x >= 1000).length;
  if (spikes > 0 && spikes <= 1) {
    // 한 번 튄 값은 다시 잰다
    const again = [];
    for (let i = 0; i < 3; i++) again.push(await once());
    if (Math.max(...again) < 1000) return { all, again, max: Math.max(...again), median: median(all), spikes: 0 };
    return { all, again, max: Math.max(...again), median: median(all), spikes };
  }
  return { all, max: Math.max(...all), median: median(all), spikes };
}
function median(a) { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

/** 되돌리기 쌓임 길이(편집 단계 수). */
export async function undoDepth(ed) {
  return ed.page.evaluate(() => window.__IH.history?.undoStack?.length ?? -1);
}
/** 되돌리기 쌓임이 n 이 될 때까지 Ctrl+Z 를 누른다(최대 30번). 누른 횟수를 돌려준다. */
export async function undoTo(ed, n) {
  let k = 0;
  while (k < 30 && (await undoDepth(ed)) > n) { await undo(ed); k++; }
  return k;
}
