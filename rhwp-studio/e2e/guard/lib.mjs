// 편집 오류 경계·교차 결함 영역 E2E 도우미.
//
// 데스크탑 흉내 다리(file/lib.mjs 의 createDesk·openDeskEditor)를 그대로 빌려 저장이 실제 파일로 떨어지게 한다.
// 예외 주입은 **페이지에서** 세션 WasmBridge 의 메서드를 한 번만 던지게 바꿔 끼우는 것으로 한다 — 제품 코드에 시험용 뒷문은 없다.
import path from 'node:path';
import { E2E_DIR, launchBrowser, sleep, startStudio, waitFor } from '../lib/harness.mjs';
import { createDesk, openDeskEditor, key, tabs, waitTabCount, hasModal, clickModal, modalButtons, toasts } from '../file/lib.mjs';

export { sleep, waitFor, createDesk, openDeskEditor, key, tabs, waitTabCount, hasModal, clickModal, modalButtons, toasts };
export const PORT = Number(process.env.E2E_PORT || 7727);
export const SHOTS = path.join(E2E_DIR, 'screenshots', 'guard');

const PRELUDE = `
  const __s = window.__docHub?.focused;
  const ih = __s?.engine?.inputHandler ?? window.__inputHandler;
  const wasm = __s?.wasm ?? window.__wasm;
`;

/** evaluate 에 `(ih, wasm, arg) => …` 함수를 넘긴다(초점 문서 기준). */
export async function inPage(ed, fn, arg) {
  return ed.page.evaluate(new Function('fnSrc', 'arg', `${PRELUDE}
    const f = (0, eval)('(' + fnSrc + ')');
    return f(ih, wasm, arg);`), fn.toString(), arg ?? null);
}

export function assert(cond, msg) { if (!cond) throw new Error(msg); }

export class Checks {
  constructor() { this.fails = []; }
  ok(cond, msg) { if (!cond) this.fails.push(msg); return !!cond; }
  eq(a, e, msg) { const A = JSON.stringify(a); const E = JSON.stringify(e); if (A !== E) this.fails.push(`${msg}: 기대 ${E}, 실제 ${A}`); return A === E; }
  done() { if (this.fails.length) throw new Error(`${this.fails.length}건 실패\n  - ${this.fails.join('\n  - ')}`); }
}

/** 새 문서(file:new-doc)를 하나 더 열고 본문을 눌러 캐럿을 둔다. */
export async function newDoc(ed) {
  const before = (await tabs(ed)).sessions.length;
  await ed.page.evaluate(() => { void window.rhwpStudio.automation.execute('file:new-doc', {}, { allowDialog: true }); });
  await waitTabCount(ed, before + 1);
  await sleep(400);
  await hideSidebar(ed);
  await clickInDocument(ed);
}

export async function hideSidebar(ed) {
  const open = await ed.page.evaluate(() => { const p = document.getElementById('side-panel-host'); return !!p && !p.hidden; });
  if (!open) return;
  const btn = await ed.page.$('.dg-panel-toggle');
  if (btn) await btn.click();
  await sleep(300);
}

/** 첫 쪽 본문 첫 줄을 누른다. */
export async function clickInDocument(ed, x = 120, y = 110) {
  const p = await inPage(ed, (ih, wasm, a) => {
    const sc = ih.container.querySelector('#scroll-content');
    const zoom = ih.viewportManager.getZoom();
    const r = sc.getBoundingClientRect();
    return { x: r.left + ih.virtualScroll.getPageLeftResolved(0, sc.clientWidth) + a.x * zoom, y: r.top + ih.virtualScroll.getPageOffset(0) + a.y * zoom };
  }, { x, y });
  await ed.page.mouse.click(p.x, p.y);
  await sleep(150);
}

export async function typeText(ed, text) {
  await ed.page.keyboard.type(text, { delay: 10 });
  await sleep(150);
}

/** 초점 문서 본문 글 전체 */
export async function bodyText(ed) {
  return inPage(ed, (ih, wasm) => {
    const out = [];
    for (let s = 0; s < wasm.getSectionCount(); s++) {
      for (let p = 0; p < wasm.getParagraphCount(s); p++) {
        const len = wasm.getParagraphLength(s, p);
        out.push(len ? wasm.getTextRange(s, p, 0, len) : '');
      }
    }
    return out.join('\n');
  });
}

/** 편집 오류 경계 상태('ready'|'recovering'|'blocked') */
export async function boundaryState(ed) {
  return inPage(ed, (ih) => ih.getCommandErrorState?.()?.status ?? null);
}

/**
 * 초점 문서 WasmBridge 의 메서드들(이름이 re 에 맞는 것)을 **다음 한 번만** 던지게 바꿔 끼운다.
 * 던질 때 엔진 상태는 건드리지 않는다(= 엔진 호출 전에 난 예외와 같다). `mutateFirst` 면 원래 메서드를
 * 먼저 부른 뒤 던진다(= 엔진 상태를 바꾼 뒤 난 예외).
 */
export async function armThrowOnce(ed, reSource, { mutateFirst = false, message = 'E2E 주입 예외' } = {}) {
  return inPage(ed, (ih, wasm, a) => {
    const re = new RegExp(a.reSource);
    const names = new Set();
    for (let o = Object.getPrototypeOf(wasm); o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      for (const n of Object.getOwnPropertyNames(o)) {
        if (n === 'constructor' || !re.test(n)) continue;
        const d = Object.getOwnPropertyDescriptor(o, n);
        if (d && typeof d.value === 'function') names.add(n);
      }
    }
    window.__armed = { fired: 0, names: [...names] };
    for (const n of names) {
      const orig = wasm[n];
      wasm[n] = function (...args) {
        // 한 번 던지면 모두 원래대로
        if (window.__armed.fired === 0) {
          window.__armed.fired += 1;
          for (const m of names) delete wasm[m];
          if (a.mutateFirst) orig.apply(this, args);
          throw new Error(`${a.message}: ${n}`);
        }
        return orig.apply(this, args);
      };
    }
    return [...names];
  }, { reSource, mutateFirst, message });
}

export async function armedFired(ed) { return ed.page.evaluate(() => window.__armed?.fired ?? 0); }

/** 막힘 알림(지속형 띠) 정보 */
export async function blockedNotice(ed) {
  return ed.page.evaluate(() => {
    const el = document.querySelector('.dg-edit-blocked');
    // hidden 속성만 보지 않는다 — 인라인 display 가 hidden 을 이겨 보이는 채 남을 수 있다(실제로 있었다)
    if (!el || getComputedStyle(el).display === 'none' || el.getClientRects().length === 0) return null;
    return { text: el.textContent.trim(), buttons: [...el.querySelectorAll('button')].map((b) => b.textContent.trim()) };
  });
}

export async function clickNoticeButton(ed, label) {
  const box = await ed.page.evaluate((label) => {
    const b = [...document.querySelectorAll('.dg-edit-blocked button')].find((x) => x.textContent.trim() === label);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, label);
  assert(box, `막힘 알림에 "${label}" 단추가 없습니다`);
  await ed.page.mouse.click(box.x, box.y);
  await sleep(300);
}

const NOISE = /favicon|Failed to load resource.*(404|hub)|ERR_CONNECTION_REFUSED|WebSocket|net::ERR/i;
export function realErrors(list, allow = []) {
  return list.filter((e) => !NOISE.test(e) && !allow.some((re) => re.test(e)));
}

export async function shot(ed, name) {
  return ed.screenshot(path.join(SHOTS, `${name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.png`));
}

export function T(name, run, opts = {}) { return { name, run, opts }; }

/** 공통 실행기 */
export async function runTests(tests, { area = 'guard', filters = [] } = {}) {
  const selected = filters.length ? tests.filter((t) => filters.some((w) => t.name.includes(w) || t.file?.includes(w))) : tests;
  const studio = await startStudio({ port: PORT });
  let browser;
  try { browser = await launchBrowser(); } catch (e) { await studio.stop(); throw e; }
  const results = [];
  try {
    for (const t of selected) {
      const started = Date.now();
      const desk = createDesk();
      let ed = null;
      try {
        ed = await openDeskEditor(browser, studio.url, desk, t.opts?.open ?? {});
        let timer;
        await Promise.race([
          t.run({ ed, desk, browser, url: studio.url }),
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`시험 시간 초과(${(t.opts?.timeoutMs ?? 180_000) / 1000}초)`)), t.opts?.timeoutMs ?? 180_000); }),
        ]).finally(() => clearTimeout(timer));
        results.push({ name: t.name, ok: true });
        console.log(`PASS  ${t.name}  (${Date.now() - started}ms)`);
      } catch (e) {
        results.push({ name: t.name, ok: false, err: e });
        console.log(`FAIL  ${t.name}  (${Date.now() - started}ms)\n      ${String(e?.stack ?? e).split('\n').slice(0, 14).join('\n      ')}`);
        try { await ed?.screenshot(path.join(SHOTS, `FAIL-${t.name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.png`)); } catch { /* 멈춤 */ }
      } finally {
        await ed?.close();
      }
    }
  } finally {
    await browser.close().catch(() => {});
    await studio.stop().catch(() => {});
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${area} 영역: ${results.length - failed.length} PASS / ${failed.length} FAIL (전체 ${results.length})`);
  for (const f of failed) console.log(`  FAIL ${f.name}`);
  return failed.length;
}
