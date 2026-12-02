// 보이는 띠(유리 리본·상태 표시줄 사이) 기준 화면 따라가기: 끌기 자동 스크롤 경계, 캐럿 따라 스크롤, Ctrl+End, PageDown.
import { T, eq, ok, sleep } from './lib.mjs';

/** 실제로 보이는 띠 — 리본(.dg-ribbon/탭 줄) 아래 끝 ~ 상태 표시줄 위 끝, 화면에서 직접 잰다 */
const band = (h) => h.page.evaluate(() => {
  const sc = document.getElementById('scroll-container');
  const r = sc.getBoundingClientRect();
  const pad = parseFloat(getComputedStyle(sc).paddingTop) || 0;
  const realH = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight').get.call(sc);
  const padB = parseFloat(getComputedStyle(sc).paddingBottom) || 0;
  return { top: r.top + sc.clientTop + pad, bottom: r.top + sc.clientTop + realH - padB, glass: document.documentElement.hasAttribute('data-dg-glass'), pad, padB };
});
const caretBox = (h) => h.page.evaluate(() => {
  const ih = window.__tses().ih;
  const rect = ih.cursor.getRect();
  const pt = window.rhwpStudio.view.pageToContent(rect.pageIndex, rect.x, rect.y);
  const sc = document.querySelector('#scroll-container > #scroll-content').getBoundingClientRect();
  return { top: sc.top + pt.top, bottom: sc.top + pt.top + rect.height * pt.zoom };
});
async function lines(h, n) {
  await h.page.evaluate((d) => {
    const dt = new DataTransfer(); dt.setData('text/plain', d);
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, Array.from({ length: n }, (_, i) => `줄 ${i} 가나다라마바사 The quick brown fox`).join('\n'));
  await h.settle('문서 채우기', 30_000);
}
const scrollTop = (h) => h.page.evaluate(() => document.getElementById('scroll-container').scrollTop);

/** 화면 캐럿 요소의 위치와 엔진 캐럿 사각형(화면 좌표)의 차이 */
const caretDrift = (h) => h.page.evaluate(() => {
  const ih = window.__tses().ih;
  const rect = ih.cursor.getRect ? ih.cursor.getRect() : null;
  const w = window.__tses().wasm;
  const p = ih.getCursorPosition();
  const fresh = w.getCursorRect(p.sectionIndex, p.paragraphIndex, p.charOffset);
  const pt = window.rhwpStudio.view.pageToContent(fresh.pageIndex, fresh.x, fresh.y);
  const sc = document.querySelector('#scroll-container > #scroll-content').getBoundingClientRect();
  const el = [...document.querySelectorAll('#scroll-container .caret, #scroll-container [class*="caret"]')].find((e) => e.offsetParent !== null && e.getBoundingClientRect().height > 4);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { dx: Math.round((r.left - (sc.left + pt.left)) * 10) / 10, dy: Math.round((r.top - (sc.top + pt.top)) * 10) / 10, cached: rect ? Math.round((rect.x - fresh.x) * 10) / 10 : null };
});

export default [
  T('큰 견본 가운데 빠른 타자(기호·한자·크기 바꾸기 섞음) — 쉰 뒤에도 화면 캐럿이 엔진 캐럿 자리에', async (h) => {
    const path = await import('node:path');
    const { PUBLIC_SAMPLES } = await import('../lib/harness.mjs');
    await h.open(path.join(PUBLIC_SAMPLES, 'kps-ai.hwp'));
    const n = await h.page.evaluate(() => window.__tses().wasm.getParagraphCount(0));
    const target = Math.min(332, n - 1);
    await h.page.evaluate((p) => window.__tses().ih.moveCursorTo({ sectionIndex: 0, paragraphIndex: p, charOffset: 0 }), target);
    await h.settle('이동');
    await h.page.keyboard.type('abcdefghij');
    await h.page.keyboard.type('Mix');
    await h.commit('漢字テスト★※→①');
    for (let i = 0; i < 3; i++) await h.chord('Control+]');
    await h.page.keyboard.type('BIG');
    await h.commit('큰글자Ω');
    for (let i = 0; i < 3; i++) await h.chord('Control+[');
    await h.page.keyboard.type(' ');
    await h.commit('끝');
    await h.page.keyboard.type('end');
    await h.settle('빠른 타자');
    const now = await caretDrift(h);
    await sleep(1500);
    await h.settle('쉰 뒤');
    const later = await caretDrift(h);
    console.log(`    [측정] 캐럿 어긋남 직후 ${JSON.stringify(now)} 쉰 뒤 ${JSON.stringify(later)}`);
    ok(later && Math.abs(later.dx) <= 1.5 && Math.abs(later.dy) <= 1.5, `쉰 뒤 화면 캐럿이 엔진 캐럿 자리에 있어야: ${JSON.stringify(later)}`);
    ok(later.cached === 0, `커서 사각형 캐시가 최신이어야: ${JSON.stringify(later)}`);
  }),

  T('끌기 자동 스크롤 — 보이는 띠 아래 끝 근처에서만 시작한다', async (h) => {
    await h.newDoc();
    await lines(h, 300);
    await h.press('Control+Home');
    const b = await band(h);
    console.log(`    [측정] 보이는 띠 ${Math.round(b.top)}~${Math.round(b.bottom)} glass=${b.glass} pad=${b.pad}/${b.padB}`);
    const start = await h.pointOf({ sectionIndex: 0, paragraphIndex: 2, charOffset: 0 });
    await h.page.mouse.move(start.x + 2, start.y + start.h / 2);
    await h.page.mouse.down();
    // 띠 아래 끝에서 120px 위 — 자동 스크롤이 없어야 한다
    await h.page.mouse.move(start.x + 40, b.bottom - 120, { steps: 6 });
    const t0 = await scrollTop(h);
    await sleep(700);
    const t1 = await scrollTop(h);
    eq(t1, t0, `띠 아래 끝 120px 위에서는 스크롤하지 않는다(${t0}→${t1})`);
    // 띠 아래 끝 10px 위 — 스크롤해야 한다
    await h.page.mouse.move(start.x + 40, b.bottom - 10, { steps: 3 });
    await sleep(700);
    const t2 = await scrollTop(h);
    ok(t2 > t1, `띠 아래 끝 근처에서는 아래로 스크롤해야 한다(${t1}→${t2})`);
    // 위로: 띠 위 끝 아래 120px — 스크롤 없음, 위 끝 10px 아래 — 위로 스크롤
    await h.page.mouse.move(start.x + 40, b.top + 120, { steps: 6 });
    const t3 = await scrollTop(h);
    await sleep(700);
    const t4 = await scrollTop(h);
    eq(t4, t3, `띠 위 끝 120px 아래에서는 스크롤하지 않는다(${t3}→${t4})`);
    await h.page.mouse.move(start.x + 40, b.top + 10, { steps: 3 });
    await sleep(700);
    const t5 = await scrollTop(h);
    ok(t5 < t4, `띠 위 끝 근처에서는 위로 스크롤해야 한다(${t4}→${t5})`);
    await h.page.mouse.up();
    await h.settle('끌기 끝');
  }),

  T('캐럿 따라 스크롤 — Ctrl+End·Enter 연타·Ctrl+Home 뒤 캐럿이 리본·상태 표시줄 밑에 숨지 않는다', async (h) => {
    await h.newDoc();
    await lines(h, 200);
    const b = await band(h);
    const inBand = async (what) => {
      await sleep(300);
      const c = await caretBox(h);
      ok(c.top >= b.top - 1 && c.bottom <= b.bottom + 1, `${what}: 캐럿 ${Math.round(c.top)}~${Math.round(c.bottom)} 가 보이는 띠 ${Math.round(b.top)}~${Math.round(b.bottom)} 안에 있어야`);
    };
    await h.press('Control+End'); await inBand('Ctrl+End');
    await h.press('Control+Home'); await inBand('Ctrl+Home');
    // 화면 맨 아래 줄까지 ↓ 로 내려가며 매번 확인
    for (let i = 0; i < 40; i++) await h.chord('ArrowDown');
    await h.settle('↓ 40'); await inBand('↓ 40번');
    for (let i = 0; i < 15; i++) await h.chord('Enter');
    await h.settle('Enter 15'); await inBand('Enter 15번');
    for (let i = 0; i < 60; i++) await h.chord('ArrowUp');
    await h.settle('↑ 60'); await inBand('↑ 60번');
  }),

  T('PageDown/PageUp — 보이는 높이만큼 움직이고 캐럿이 보인다', async (h) => {
    await h.newDoc();
    await lines(h, 300);
    await h.press('Control+Home');
    const b = await band(h);
    const vis = b.bottom - b.top;
    const s0 = await scrollTop(h);
    await h.press('PageDown'); await sleep(300);
    const s1 = await scrollTop(h);
    const moved = s1 - s0;
    console.log(`    [측정] PageDown 이동 ${moved}px, 보이는 높이 ${Math.round(vis)}px`);
    ok(moved > vis * 0.5 && moved <= vis + 2, `PageDown 이동량 ${moved} 은 보이는 높이 ${Math.round(vis)} 이하·절반 넘게`);
    await h.press('PageUp'); await sleep(300);
    eq(await scrollTop(h), s0, 'PageUp 으로 제자리');
  }),
];
