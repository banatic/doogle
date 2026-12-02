// 글 편집·서식 영역 전용 도우미 — 공용 하네스(lib/harness.mjs) 위에 얹는다.
//
// 엔진 상태 읽기(문서 글·서식 스냅숏, 커서·선택)와 사용자 입력 도우미(본문 누르기, 한글 조합)를 모은다.
// 엔진 API 는 준비와 확인에만 쓴다 — 동작 자체는 키보드·마우스·단추로 몬다.
import path from 'node:path';
import { E2E_DIR, launchBrowser, openEditor, sleep, startStudio, waitFor } from '../lib/harness.mjs';

export { sleep, waitFor };
export const PORT = Number(process.env.E2E_PORT || 7722);
export const SHOTS = path.join(E2E_DIR, 'screenshots', 'text');

/** 서버·브라우저를 띄우고 fn(ctx) 를 돌린 뒤 반드시 닫는다. */
export async function withStudio(fn) {
  const studio = await startStudio({ port: PORT });
  let browser;
  try {
    browser = await launchBrowser();
    return await fn({ studio, browser });
  } finally {
    await browser?.close().catch(() => {});
    await studio.stop();
  }
}

/** 지금 초점 문서의 세션 핸들(페이지 안에서 쓴다). */
const SESSION_JS = `(() => {
  const hub = window.__docHub;
  const s = hub?.focused;
  return s ? { wasm: s.wasm, ih: s.engine.inputHandler, bus: s.eventBus, state: s.documentState } : null;
})()`;

/** 편집기 화면을 열고 시험 도우미를 붙인다. */
export async function openText(browser, studio, opts = {}) {
  const ed = await openEditor(browser, studio.url, opts);
  const page = ed.page;
  await page.evaluate((src) => { window.__tses = () => (0, eval)(src); }, SESSION_JS);
  const h = {
    ...ed,
    /** 새 빈 문서(Alt+N 과 같은 명령). */
    async newDoc() {
      await page.evaluate(() => window.rhwpStudio.automation.execute('file:new-doc'));
      await page.waitForFunction(() => !!window.__tses?.() && window.__tses().wasm.pageCount > 0, { timeout: 60_000 });
      await sleep(600);
      await ed.alive('새 문서', 10_000);
      await h.clickBodyStart();
    },
    async open(file) {
      await ed.openDocument(file);
      await page.waitForFunction(() => !!window.__tses?.() && window.__tses().wasm.pageCount > 0, { timeout: 60_000 });
    },
    /** 첫 쪽 본문 왼쪽 위(첫 문단 시작 근처)를 누른다. */
    async clickBodyStart() {
      const pt = await h.pointOf({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 });
      await page.mouse.click(pt.x + 1, pt.y + pt.h / 2);
      await sleep(150);
    },
    /** 문서 위치 → 화면 좌표(캐럿 사각형). */
    async pointOf(pos) {
      return page.evaluate((p) => {
        const { wasm } = window.__tses();
        const r = wasm.getCursorRect(p.sectionIndex, p.paragraphIndex, p.charOffset);
        const pt = window.rhwpStudio.view.pageToContent(r.pageIndex, r.x, r.y);
        // 초점 세션의 스크롤 영역만 id="scroll-container" 를 갖는다(doogle/workspace)
        const sc = document.querySelector('#scroll-container > #scroll-content');
        const rect = sc.getBoundingClientRect();
        return { x: rect.left + pt.left, y: rect.top + pt.top, h: r.height * pt.zoom, pageIndex: r.pageIndex };
      }, pos);
    },
    /** 캐럿을 화면 안으로 오게 한 뒤 그 자리 좌표 */
    async revealPoint(pos) {
      await page.evaluate((p) => {
        const { ih } = window.__tses();
        ih.moveCursorTo(p);
      }, pos);
      await sleep(200);
      return h.pointOf(pos);
    },
    cursor: () => page.evaluate(() => {
      const p = window.__tses().ih.getCursorPosition();
      return { sec: p.sectionIndex, para: p.paragraphIndex, off: p.charOffset, cell: p.parentParaIndex !== undefined };
    }),
    selection: () => page.evaluate(() => {
      const ih = window.__tses().ih;
      const s = ih.cursor.getSelectionOrdered?.();
      if (!s) return null;
      const f = (p) => ({ para: p.paragraphIndex, off: p.charOffset });
      const st = f(s.start); const en = f(s.end);
      if (st.para === en.para && st.off === en.off) return null;
      return { start: st, end: en };
    }),
    /** 본문 글(구역 0..n, 문단 배열). */
    texts: () => page.evaluate(() => {
      const { wasm } = window.__tses();
      const out = [];
      const sc = wasm.getSectionCount();
      for (let s = 0; s < sc; s++) {
        const n = wasm.getParagraphCount(s);
        for (let p = 0; p < n; p++) {
          const len = wasm.getParagraphLength(s, p);
          out.push(len > 0 ? wasm.getTextRange(s, p, 0, len) : '');
        }
      }
      return out;
    }),
    /** 문단 글 하나 */
    paraText: (para, sec = 0) => page.evaluate((s, p) => {
      const { wasm } = window.__tses();
      const len = wasm.getParagraphLength(s, p);
      return len > 0 ? wasm.getTextRange(s, p, 0, len) : '';
    }, sec, para),
    charAt: (para, off, sec = 0) => page.evaluate((s, p, o) => window.__tses().wasm.getCharPropertiesAt(s, p, o), sec, para, off),
    paraAt: (para, sec = 0) => page.evaluate((s, p) => window.__tses().wasm.getParaPropertiesAt(s, p), sec, para),
    /**
     * 문서 스냅숏 — 문단별 글, 글자 서식 구간(속성으로 비교, id 아님), 문단 서식.
     * 되돌리기 뒤 "처음과 같은가"를 보는 데 쓴다. maxParas 를 넘으면 앞쪽만.
     */
    snapshot: (maxParas = 400) => page.evaluate((maxP) => {
      const { wasm } = window.__tses();
      const CK = ['fontFamily', 'fontSize', 'bold', 'italic', 'underline', 'strikethrough', 'textColor', 'shadeColor', 'superscript', 'subscript'];
      const PK = ['alignment', 'lineSpacing', 'lineSpacingType', 'marginLeft', 'marginRight', 'indent', 'spacingBefore', 'spacingAfter', 'headType', 'paraLevel', 'numberingId'];
      const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o?.[k] ?? null]));
      const out = [];
      const sc = wasm.getSectionCount();
      for (let s = 0; s < sc && out.length < maxP; s++) {
        const n = wasm.getParagraphCount(s);
        for (let p = 0; p < n && out.length < maxP; p++) {
          const len = wasm.getParagraphLength(s, p);
          const text = len > 0 ? wasm.getTextRange(s, p, 0, len) : '';
          const runs = [];
          let prev = null;
          // 글자마다 속성을 읽어 같은 것끼리 묶는다(구간 id 가 바뀌어도 속성이 같으면 같다)
          for (let o = 0; o < Math.max(1, len); o++) {
            const key = JSON.stringify(pick(wasm.getCharPropertiesAt(s, p, o), CK));
            if (key === prev) runs[runs.length - 1].n++;
            else { runs.push({ n: 1, k: key }); prev = key; }
          }
          out.push({ text, runs, para: JSON.stringify(pick(wasm.getParaPropertiesAt(s, p), PK)) });
        }
      }
      return out;
    }, maxParas),
    pageCount: () => page.evaluate(() => window.__tses().wasm.pageCount),
    isDirty: () => page.evaluate(() => window.__tses().state.isDirty()),
    /** 편집 입력(textarea)에 초점이 있는가 */
    focused: () => page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'),
    /** 명령 실행(준비용) */
    exec: (id, params) => page.evaluate((i, p) => window.rhwpStudio.automation.execute(i, p), id, params),
    /** 키 하나 + 확인(멈춤·오류) */
    async press(key, label) {
      await chord(page, key);
      await h.settle(label ?? key);
    },
    chord: (key) => chord(page, key),
    async type(text, label) {
      await page.keyboard.type(text);
      await h.settle(label ?? `타자 "${text.slice(0, 20)}"`);
    },
    /** 동작 뒤 확인 둘: 멈춤 없음, 콘솔 오류 없음 */
    async settle(label, budget = 5000) {
      const ms = await ed.alive(label, budget);
      const errs = ed.takeConsoleErrors().filter((e) => !IGNORED_CONSOLE.some((re) => re.test(e)));
      if (errs.length) throw new Error(`콘솔 오류 — ${label}:\n  ${errs.join('\n  ')}`);
      return ms;
    },
    /** 한글 조합(CDP) */
    async compose(text) {
      const cdp = await h.cdp();
      await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    },
    async commit(text) {
      const cdp = await h.cdp();
      await cdp.send('Input.insertText', { text });
    },
    /** 음절 조합 흉내: ['ㅎ','하','한'] 처럼 단계별 조합 뒤 확정 */
    async composeSyllables(steps, commitText) {
      for (const st of steps) { await h.compose(st); await sleep(20); }
      await h.commit(commitText ?? steps[steps.length - 1]);
      await sleep(30);
    },
    /**
     * 조합 중 눌린 키(Windows IME 처럼 keyCode 229 · key 'Process' · code 는 실제 키).
     * keyDown 만 보낸다 — keyUp 은 imeKeyUp 으로. modifiers: 1=Alt 2=Ctrl 4=Meta 8=Shift
     */
    async imeKeyDown(code, modifiers = 0) {
      const cdp = await h.cdp();
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', code, windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229, modifiers });
    },
    async imeKeyUp(code, key, vk, modifiers = 0) {
      const cdp = await h.cdp();
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
    },
    /** 같은 자리를 n 번 잇달아 누른다(실제 브라우저처럼 clickCount 1,2,3… 을 올린다) */
    async multiClick(x, y, n) {
      const cdp = await h.cdp();
      await page.mouse.move(x, y);
      for (let i = 1; i <= n; i++) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: i });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: i });
      }
      await h.settle(`${n}번 누르기`);
    },
    _cdp: null,
    async cdp() {
      if (!h._cdp) h._cdp = await page.createCDPSession();
      return h._cdp;
    },
    async shot(name) { return ed.screenshot(path.join(SHOTS, `${name}.png`)); },
  };
  return h;
}

const MOD = { Ctrl: 'Control', Control: 'Control', Shift: 'Shift', Alt: 'Alt', Meta: 'Meta' };
/** 'Ctrl+Shift+ArrowLeft' 같은 조합 키를 누른다 */
export async function chord(page, combo) {
  const parts = combo.split('+');
  const key = parts.pop();
  const mods = parts.map((m) => MOD[m] ?? m);
  for (const m of mods) await page.keyboard.down(m);
  try { await page.keyboard.press(key); } finally {
    for (const m of mods.reverse()) await page.keyboard.up(m);
  }
}

/** 시험과 무관한 알려진 콘솔 소음(글꼴 내려받기 실패 등 — 환경 탓). */
const IGNORED_CONSOLE = [
  /Failed to load resource/i,
  /favicon/i,
  /\[font/i,
];

/** 어서션 */
export function eq(actual, expected, what) {
  const a = JSON.stringify(actual); const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}\n  기대: ${e}\n  실제: ${a}`);
}
export function ok(cond, what) { if (!cond) throw new Error(what); }

/** 두 스냅숏이 같은지 — 다르면 처음 다른 문단을 보여 준다 */
export function sameSnapshot(a, b, what) {
  if (a.length !== b.length) {
    throw new Error(`${what}: 문단 수 ${a.length} ≠ ${b.length}\n  A: ${JSON.stringify(a.map((x) => x.text)).slice(0, 600)}\n  B: ${JSON.stringify(b.map((x) => x.text)).slice(0, 600)}`);
  }
  for (let i = 0; i < a.length; i++) {
    const x = JSON.stringify(a[i]); const y = JSON.stringify(b[i]);
    if (x !== y) throw new Error(`${what}: 문단 ${i} 다름\n  A: ${x.slice(0, 900)}\n  B: ${y.slice(0, 900)}`);
  }
}

/** 시험 파일 하나 = { name, run(ctx) } 배열. run.mjs 가 차례로 돌린다. */
export function defineTests(list) { return list; }

/** 각 시험: 새 편집기 화면을 열고 fn(h) 후 닫는다 */
export function T(name, fn, opts = {}) {
  return {
    name,
    async run({ studio, browser }) {
      const h = await openText(browser, studio, opts);
      try { await fn(h); } catch (e) {
        await h.shot(name.replace(/[^\w가-힣-]+/g, '_')).catch(() => {});
        throw e;
      } finally { await h._cdp?.detach().catch(() => {}); await h.close(); }
    },
  };
}
