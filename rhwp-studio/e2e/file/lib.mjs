// 파일 열기·저장·문서 탭·복구 영역 전용 도우미.
//
//  - 데스크탑 셸(doogle-desk) 흉내: `window.__TAURI_INTERNALS__.invoke` 를 Node 가 진짜 임시 파일로 처리한다
//    (doogle-agent/eval/probes/desk-files.mjs 와 같은 방식). 사용자는 데스크탑 앱을 쓴다 — 열기·저장은 이 길로 본다.
//  - 문서 지문(fingerprint): 구역·쪽·문단 수, 본문 글자, 개체(표·그림…) 수 — 저장 → 다시 열기 왕복 비교에 쓴다.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { openEditor, REPO_ROOT, sleep, STUDIO_DIR, waitFor } from '../lib/harness.mjs';

export { sleep, waitFor, REPO_ROOT, STUDIO_DIR };
export const PORT = Number(process.env.E2E_PORT ?? 7724);
export const SHOTS = path.join(STUDIO_DIR, 'e2e', 'screenshots', 'file');

const require = createRequire(path.join(STUDIO_DIR, 'package.json'));
const { PNG } = require('pngjs');

/** 저장소의 견본 문서 전부 (git 이 추적하는 hwp·hwpx·hml) — 암호 문서는 따로 */
export const SAMPLES = [
  'rhwp-studio/public/samples/BlogForm_BookReview.hwp',
  'rhwp-studio/public/samples/basic/KTX.hwp',
  'rhwp-studio/public/samples/biz_plan.hwp',
  'rhwp-studio/public/samples/field-01.hwp',
  'rhwp-studio/public/samples/footnote-01.hwp',
  'rhwp-studio/public/samples/form-002.hwpx',
  'rhwp-studio/public/samples/issue1949_giant_cell_nested_tables_perf.hwp',
  'rhwp-studio/public/samples/kps-ai.hwp',
  'rhwp-studio/public/samples/number-bullet.hwp',
  'rhwp-studio/public/samples/oullim-01.hwp',
  'rhwp-studio/public/samples/para-head-num-2.hwp',
  'rhwp-studio/public/samples/shift-return.hwp',
  'rhwp-studio/public/samples/tac-case-001.hwp',
  'samples/hml/formatting_table.hml',
  'samples/hwpx/aift.hwpx',
  'samples/hwpx/ref/ref_empty.hwpx',
  'samples/render-p35-font-native-bitmap.hwpx',
  'saved/blank2010.hwp',
  'tests/fixtures/hwp_password/hangul2024_plain.hwp',
].map((p) => path.join(REPO_ROOT, p));

export const PASSWORD_DOCS = {
  abc123: path.join(REPO_ROOT, 'tests/fixtures/hwp_password/hangul2024_abc123.hwp'),
  korean: path.join(REPO_ROOT, 'tests/fixtures/hwp_password/hangul2024_image_korean.hwp'),
};

export async function tempDir(tag) {
  return fs.mkdtemp(path.join(os.tmpdir(), `doogle-e2e-file-${tag}-`));
}

// ── 데스크탑 셸 흉내 ─────────────────────────────────────────

/** Node 쪽 상태. 시험이 nextOpen·nextSave·locked·delays 를 바꿔 끼운다. */
export function createDesk() {
  const desk = {
    calls: [],
    nextOpen: null,
    nextSave: null,
    /** pick_save_file 이 부를 때마다 차례로 줄 경로 */
    saveQueue: [],
    /** pick_open_file 이 부를 때마다 차례로 줄 경로(열기를 잇달아 누를 때) */
    openQueue: [],
    locked: new Set(),
    /** 명령별 지연(ms) — 느린 디스크 흉내 */
    delays: {},
    openRequests: [],
    closeConfirmed: 0,
    count(cmd, pred = () => true) { return this.calls.filter((c) => c.cmd === cmd && pred(c)).length; },
    /** 다 쓴 저장(진행 중·실패 제외) */
    writes() { return this.calls.filter((c) => c.cmd === 'save_file' && c.done && !c.error).map((c) => c.path); },
    async call(cmd, args, headers) {
      const entry = { cmd, path: args?.path ?? (headers?.['x-doogle-path'] ? decodeURIComponent(headers['x-doogle-path']) : undefined) };
      this.calls.push(entry);
      try {
        if (this.delays[cmd]) await sleep(this.delays[cmd]);
        switch (cmd) {
          // AI 서비스(hub)는 이 영역에서 띄우지 않는다 — 다리가 끝내 답하지 않는 것으로 둔다(연결 중 상태)
          case 'hub_info': return new Promise(() => {});
          case 'open_file': return { bytes: (await fs.readFile(args.path)).toString('base64') };
          case 'save_file': {
            if (this.locked.has(entry.path)) throw '저장하지 못했습니다: 다른 프로세스가 파일을 사용 중입니다. (os error 32)';
            const tmp = `${entry.path}.e2e.tmp`;
            await fs.writeFile(tmp, Buffer.from(args.bytes, 'base64'));
            await fs.rename(tmp, entry.path);
            entry.done = true;
            return { value: null };
          }
          case 'pick_open_file': { const p = this.openQueue.length ? this.openQueue.shift() : this.nextOpen; this.nextOpen = null; return { value: p }; }
          case 'pick_save_file': {
            entry.suggested = args?.suggestedName ?? null;
            const p = this.saveQueue.length ? this.saveQueue.shift() : this.nextSave;
            this.nextSave = null;
            return { value: p };
          }
          case 'take_open_requests': { const v = this.openRequests.splice(0); return { value: v }; }
          case 'file_stat': return { value: { exists: await fs.access(args.path).then(() => true, () => false) } };
          case 'default_app_status': return { value: { supported: false, exts: [], hint: null } };
          case 'list_templates': return { value: [] };
          case 'update_check': return { value: null };
          case 'plugin:app|version': return { value: '0.0.0-e2e' };
          case 'confirm_close': this.closeConfirmed += 1; return { value: null };
          case 'set_close_guard': case 'reveal_in_folder': case 'open_external': case 'open_hub_log': case 'set_default_app':
          case 'print_document': case 'print_pdf':
            return { value: null };
          default:
            if (cmd.startsWith('plugin:window|')) return { value: cmd.endsWith('is_maximized') ? false : null };
            throw `알 수 없는 명령: ${cmd}`;
        }
      } catch (error) {
        entry.error = String(error?.message ?? error);
        return { error: entry.error };
      }
    },
  };
  return desk;
}

/** 데스크탑 흉내 다리를 끼운 편집기를 연다 */
export async function openDeskEditor(browser, url, desk, opts = {}) {
  const ed = await openEditor(browser, url, {
    ...opts,
    beforeLoad: async (page) => {
      await page.exposeFunction('__deskCall', (cmd, args, headers) => desk.call(cmd, args, headers));
      await page.evaluateOnNewDocument(() => {
        const callbacks = new Map();
        const listeners = new Map();
        let seq = 0;
        const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
        window.__deskEmit = (event, payload) => {
          for (const [, l] of listeners) if (l.event === event) callbacks.get(l.handler)?.({ event, payload });
        };
        window.__TAURI_INTERNALS__ = {
          transformCallback(cb) { const id = ++seq; callbacks.set(id, cb); return id; },
          async invoke(cmd, args, options) {
            if (cmd === 'plugin:event|listen') { const id = ++seq; listeners.set(id, args); return id; }
            if (cmd === 'plugin:event|unlisten') { listeners.delete(args.eventId); return null; }
            const payload = args instanceof Uint8Array ? { bytes: b64(args) } : args instanceof ArrayBuffer ? { bytes: b64(new Uint8Array(args)) } : args;
            const r = await window.__deskCall(cmd, payload ?? {}, options?.headers ?? null);
            if (r && typeof r.error === 'string') throw r.error;
            if (r && typeof r.bytes === 'string') return Uint8Array.from(atob(r.bytes), (c) => c.charCodeAt(0)).buffer;
            return r ? r.value : null;
          },
        };
      });
      if (opts.beforeLoad) await opts.beforeLoad(page);
    },
  });
  ed.desk = desk;
  return ed;
}

// ── 화면 조작 ───────────────────────────────────────────────

/** 커맨드를 메뉴·단축키와 같은 dispatcher 로 보낸다(기다리지 않는다 — 대화상자가 뜰 수 있다) */
export function runCommand(ed, id) {
  return ed.page.evaluate((cmd) => { void Promise.resolve().then(() => window.rhwpStudio.automation.execute(cmd, {}, { allowDialog: true })); }, id);
}

/** 데스크탑 "열기" — OS 열기 대화상자가 file 을 고른 것으로 한다 */
export async function openNative(ed, file) {
  ed.desk.openQueue.push(file);
  await runCommand(ed, 'ext:doogle.open-native');
}

export async function key(ed, combo) {
  const parts = combo.split('+');
  const mods = parts.slice(0, -1);
  const k = parts.at(-1);
  for (const m of mods) await ed.page.keyboard.down(m);
  await ed.page.keyboard.press(k);
  for (const m of mods.reverse()) await ed.page.keyboard.up(m);
}

/** 열린 문서(탭) 목록과 초점 */
export function tabs(ed) {
  return ed.page.evaluate(() => {
    const hub = window.__docHub;
    return {
      focused: hub.focused?.id ?? null,
      opening: hub.isOpening,
      sessions: hub.sessions.map((s) => ({
        id: s.id, name: s.wasm.fileName, pages: s.wasm.pageCount, dirty: s.documentState.isDirty(),
        path: s.path, ready: s.ready, blank: s.blank,
        handle: s.wasm.currentFileHandle?.path ?? s.wasm.currentFileHandle?.name ?? null,
      })),
      tabEls: [...document.querySelectorAll('.dg-doctab')].map((t) => ({
        label: t.querySelector('.dg-doctab-label')?.textContent ?? '', selected: t.getAttribute('aria-selected') === 'true', dirty: t.dataset.dirty === 'true',
      })),
      title: document.title,
    };
  });
}

export async function waitTabCount(ed, n, timeout = 60_000) {
  await waitFor(async () => {
    const t = await tabs(ed);
    return t.sessions.length === n && !t.opening && t.sessions.every((s) => s.ready);
  }, timeout, `문서 탭이 ${n}개가 되지 않았습니다`);
}

/** 초점 문서가 name 이 될 때까지 */
export async function waitFocusedName(ed, name, timeout = 60_000) {
  await waitFor(async () => {
    const t = await tabs(ed);
    const f = t.sessions.find((s) => s.id === t.focused);
    return !t.opening && f?.name === name && f.ready;
  }, timeout, `초점 문서가 ${name} 이 되지 않았습니다: ${JSON.stringify((await tabs(ed)).sessions.map((s) => s.name))}`);
}

export function focusedDirty(ed) {
  return ed.page.evaluate(() => !!window.__docHub.focused?.documentState.isDirty());
}

/** 탭 줄의 탭을 마우스로 누른다 */
export async function clickTab(ed, index) {
  const box = await ed.page.evaluate((i) => {
    const t = document.querySelectorAll('.dg-doctab')[i];
    if (!t) return null;
    t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = t.querySelector('.dg-doctab-label').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, index);
  assert.ok(box, `${index} 번째 탭이 없습니다`);
  await ed.page.mouse.click(box.x, box.y);
}

export async function clickTabClose(ed, index) {
  const box = await ed.page.evaluate((i) => {
    const t = document.querySelectorAll('.dg-doctab')[i];
    if (!t) return null;
    t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = t.querySelector('.dg-doctab-close').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, index);
  assert.ok(box, `${index} 번째 탭이 없습니다`);
  await ed.page.mouse.click(box.x, box.y);
}

/** 문서 본문을 눌러 캐럿을 놓는다(첫 쪽 위쪽) */
export async function clickInDocument(ed, dy = 200) {
  const box = await ed.page.evaluate((offset) => {
    const c = document.querySelector('#scroll-container canvas');
    const r = (c ?? document.querySelector('#scroll-container')).getBoundingClientRect();
    return { x: r.x + Math.min(r.width / 2, 300), y: r.y + Math.min(offset, r.height - 20) };
  }, dy);
  await ed.page.mouse.click(box.x, box.y);
  await sleep(150);
}

export async function typeText(ed, text) {
  await ed.page.keyboard.type(text, { delay: 10 });
}

export function modalButtons(ed) {
  return ed.page.evaluate(() => [...document.querySelectorAll('.modal-overlay button, dialog[open] button')]
    .filter((b) => b.offsetParent !== null || b.getClientRects().length > 0).map((b) => b.textContent.trim()).filter(Boolean));
}

export async function waitModal(ed, timeout = 15_000) {
  await waitFor(async () => (await modalButtons(ed)).length > 0, timeout, '대화상자가 뜨지 않았습니다');
  return modalButtons(ed);
}

export function hasModal(ed) {
  return ed.page.evaluate(() => !!document.querySelector('.modal-overlay, dialog[open]'));
}

/** 대화상자의 단추를 마우스로 누른다 (글자가 정확히 같거나 정규식에 맞는 것) */
export async function clickModal(ed, label) {
  const box = await ed.page.evaluate((text, isRe) => {
    const re = isRe ? new RegExp(text) : null;
    const b = [...document.querySelectorAll('.modal-overlay button, dialog[open] button')]
      .find((x) => (re ? re.test(x.textContent.trim()) : x.textContent.trim() === text) && x.getClientRects().length > 0);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, label instanceof RegExp ? label.source : label, label instanceof RegExp);
  assert.ok(box, `대화상자에 "${label}" 단추가 없습니다: ${JSON.stringify(await modalButtons(ed))}`);
  await ed.page.mouse.click(box.x, box.y);
  await sleep(250);
}

export function toasts(ed) {
  return ed.page.evaluate(() => [...document.querySelectorAll('#rhwp-toast-container > *, .dg-toast')].map((n) => n.textContent?.trim() ?? '').filter(Boolean));
}

// ── 문서 읽기(확인용) ─────────────────────────────────────────

/** 지금 문서의 지문 — 구역·쪽·문단 수, 본문 글자, 개체 종류별 수 */
export function fingerprint(ed) {
  return ed.page.evaluate(() => {
    const w = window.__wasm;
    const sections = w.getSectionCount();
    const paras = [];
    let text = '';
    for (let s = 0; s < sections; s++) {
      const n = w.getParagraphCount(s);
      paras.push(n);
      for (let p = 0; p < n; p++) {
        const len = w.getParagraphLength(s, p);
        text += (len > 0 ? w.getTextRange(s, p, 0, len) : '') + '\n';
      }
    }
    const controls = {};
    let controlList = [];
    try {
      const raw = w.getControls();
      controlList = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch { /* 없는 빌드 */ }
    for (const c of controlList) controls[c.ctrlId] = (controls[c.ctrlId] ?? 0) + 1;
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
    return {
      pages: w.pageCount, sections, paragraphs: paras.reduce((a, b) => a + b, 0), parasPerSection: paras,
      textLength: text.replace(/\n/g, '').length, textHash: h, controls, sourceFormat: w.getSourceFormat(),
      textSample: text.slice(0, 120),
    };
  });
}

/** 두 지문의 차이(같으면 빈 배열). 쪽 수 차이는 따로 본다(글꼴로 흔들릴 수 있어 보고만). */
export function diffFingerprint(a, b) {
  const out = [];
  for (const k of ['sections', 'paragraphs', 'textLength', 'textHash', 'pages']) if (a[k] !== b[k]) out.push(`${k}: ${a[k]} → ${b[k]}`);
  const keys = new Set([...Object.keys(a.controls), ...Object.keys(b.controls)]);
  for (const k of keys) if ((a.controls[k] ?? 0) !== (b.controls[k] ?? 0)) out.push(`개체 '${k}': ${a.controls[k] ?? 0} → ${b.controls[k] ?? 0}`);
  return out;
}

/** 첫 쪽 캔버스가 빈 화면이 아닌가 — 어두운 픽셀 비율(0~1) */
export async function firstPageInk(ed) {
  const rect = await ed.page.evaluate(() => {
    const c = document.querySelector('#scroll-container canvas');
    if (!c) return null;
    const r = c.getBoundingClientRect();
    // 떠 있는 사이드바(AI 도우미)가 쪽 오른쪽을 덮는다 — 덮인 데는 재지 않는다
    let right = Math.min(r.right, innerWidth);
    for (const el of document.querySelectorAll('#side-panel-host, .dg-sidebar')) {
      const s = el.getBoundingClientRect();
      if (!el.hidden && s.width > 0 && s.height > 0 && s.left < right && s.left > r.x) right = s.left - 2;
    }
    const bottom = Math.min(r.bottom, (document.getElementById('status-bar')?.getBoundingClientRect().top ?? innerHeight));
    const x = Math.max(0, r.x), y = Math.max(0, r.y);
    return { x, y, width: right - x, height: bottom - y };
  });
  if (!rect || rect.width < 10 || rect.height < 10) return 0;
  await sleep(300);
  const buf = await ed.page.screenshot({ clip: rect });
  const png = PNG.sync.read(buf);
  const lum = (i) => 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2];
  // 쪽(흰 종이) 자리 = 거의 흰 픽셀의 테두리 상자. 그 안의 어두운 픽셀 비율을 잉크로 본다(바탕 회색은 세지 않는다).
  let x0 = png.width, y0 = png.height, x1 = -1, y1 = -1;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      if (lum((y * png.width + x) * 4) >= 250) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (x1 < 0) return 0;
  // 쪽 모서리 표시(여백 꺾쇠)는 연한 회색이다 — 그보다 짙은 픽셀만 잉크로 센다
  let ink = 0, total = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      total++;
      if (lum((y * png.width + x) * 4) < 110) ink++;
    }
  }
  return total ? ink / total : 0;
}

/** 콘솔 오류 중 이 영역이 일부러 일으킨 것(실패 알림 시험)을 거른다 */
export function unexpectedErrors(list, allow = []) {
  const base = [
    /Failed to load resource/i, // 견본의 외부 그림·글꼴 404
    /favicon/i,
  ];
  return list.filter((t) => ![...base, ...allow].some((re) => re.test(t)));
}

/** 시험 하나의 공통 마무리 확인 — 멈춤 없음 + 예상 못 한 콘솔 오류 없음 */
export async function checkHealthy(ed, label, allow = []) {
  await ed.alive(label);
  const errors = unexpectedErrors(ed.takeConsoleErrors(), allow);
  assert.deepEqual(errors, [], `${label}: 콘솔 오류`);
}

export async function shot(ed, name) {
  await fs.mkdir(SHOTS, { recursive: true });
  return ed.screenshot(path.join(SHOTS, `${name}.png`));
}

/** 시험 사이에 남은 IndexedDB(자동 저장·최근 문서)는 컨텍스트마다 따로라 지울 필요가 없다. */
export const ms = (t0) => Math.round(performance.now() - t0);
