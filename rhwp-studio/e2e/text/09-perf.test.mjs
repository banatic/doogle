// 성능·멈춤: 100쪽급 문서에서 타자 지연, 빠른 연타, 길게 누른 키 반복, 쪽 경계 입력.
import { T, eq, ok, sleep } from './lib.mjs';

async function bigDoc(h, lines = 4500) {
  await h.newDoc();
  const big = Array.from({ length: lines }, (_, i) => `${i}번째 줄 — 가나다라마바사아자차카타파하 The quick brown fox ${i}`).join('\n');
  const t0 = Date.now();
  await h.page.evaluate((d) => {
    const dt = new DataTransfer(); dt.setData('text/plain', d);
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, big);
  await h.settle('큰 문서 만들기', 60_000);
  const pages = await h.pageCount();
  console.log(`    [측정] ${lines}줄 붙여 넣기 ${Date.now() - t0}ms → ${pages}쪽`);
  return pages;
}
/** 키 하나 누르고 다음 화면 그리기까지 */
async function keyLatency(h, key) {
  const t0 = Date.now();
  await h.page.keyboard.press(key);
  await h.alive(`키 ${key}`, 10_000);
  return Date.now() - t0;
}
function stats(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return { avg: Math.round(arr.reduce((a, b) => a + b, 0) / arr.length), p95: s[Math.floor(s.length * 0.95)], max: s[s.length - 1] };
}

export default [
  T('100쪽 문서 — 중간·끝에서 타자 지연', async (h) => {
    // 기준: 같은 조건(같은 기계 부하)의 빈 문서 타자 지연 — CPU 경합을 배수로 가린다
    await h.newDoc();
    const base = [];
    for (const ch of 'abcdefghij') base.push(await keyLatency(h, ch));
    const b = stats(base);
    console.log(`    [측정] 빈 문서 타자 지연 avg ${b.avg}ms max ${b.max}ms`);
    const pages = await bigDoc(h);
    ok(pages >= 90, `90쪽 이상이어야: ${pages}`);
    // 중간
    const mid = Math.floor(4500 / 2);
    await h.page.evaluate((p) => window.__tses().ih.moveCursorTo({ sectionIndex: 0, paragraphIndex: p, charOffset: 3 }), mid);
    await h.settle('중간으로');
    const lat = [];
    for (const ch of 'abcdefghijklmnopqrstuvwxyz0123') lat.push(await keyLatency(h, ch));
    const s1 = stats(lat);
    console.log(`    [측정] 중간 타자 지연 avg ${s1.avg}ms p95 ${s1.p95}ms max ${s1.max}ms`);
    ok((await h.paraText(mid)).startsWith('225abcdefghijklmnopqrstuvwxyz0123'), '중간 타자 결과');
    // Enter 로 문단 나누기 지연(뒤 쪽 전부 다시 조판)
    const le = [];
    for (let i = 0; i < 10; i++) le.push(await keyLatency(h, 'Enter'));
    const s2 = stats(le);
    console.log(`    [측정] 중간 Enter 지연 avg ${s2.avg}ms max ${s2.max}ms`);
    // 끝
    await h.press('Control+End');
    const lend = [];
    for (const ch of 'endtyping') lend.push(await keyLatency(h, ch));
    const s3 = stats(lend);
    console.log(`    [측정] 끝 타자 지연 avg ${s3.avg}ms max ${s3.max}ms`);
    ok((await h.texts()).at(-1).endsWith('endtyping'), '끝 타자 결과');
    // 한계: 큰 문서 타자가 빈 문서의 3배를 넘으면 문서 크기에 비례하는 비용이 있다(N1)
    const ratio = s1.avg / Math.max(1, b.avg);
    console.log(`    [측정] 중간 타자 / 빈 문서 = ${ratio.toFixed(1)}배`);
    ok(ratio < 3, `큰 문서 타자 지연이 빈 문서의 ${ratio.toFixed(1)}배(중간 avg ${s1.avg}ms, 빈 문서 avg ${b.avg}ms)`);
    ok(s2.max < 3000, `Enter 지연이 3초를 넘었다: ${s2.max}ms`);
  }),

  T('빠른 연타 — 300자를 간격 없이 쳐도 글자를 잃지 않는다', async (h) => {
    await h.newDoc();
    const text = 'The quick brown fox jumps over the lazy dog. '.repeat(7).slice(0, 300);
    const t0 = Date.now();
    await h.page.keyboard.type(text, { delay: 0 });
    await h.settle('연타', 15_000);
    console.log(`    [측정] 300자 연타 ${Date.now() - t0}ms`);
    eq((await h.texts()).join(''), text, '친 글 그대로');
    // 한글 빠른 조합 100음절
    for (let i = 0; i < 50; i++) { await h.compose('ㄱ'); await h.compose('가'); await h.commit('가'); await h.compose('ㄴ'); await h.compose('나'); await h.commit('나'); }
    await h.settle('빠른 조합', 15_000);
    eq((await h.texts()).join('').slice(300), '가나'.repeat(50), '한글 빠른 조합 그대로');
  }),

  T('길게 누른 키 반복(자동 반복 Backspace·→) — 멈춤 없음', async (h) => {
    await bigDoc(h, 600);
    await h.press('Control+End');
    const full = (await h.texts()).join('\n');
    const cdp = await h.cdp();
    const t0 = Date.now();
    for (let i = 0; i < 150; i++) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, autoRepeat: i > 0 });
    }
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    const ms = await h.settle('Backspace 반복', 15_000);
    console.log(`    [측정] Backspace 150회 반복 ${Date.now() - t0}ms (끝 응답 ${ms}ms)`);
    eq((await h.texts()).join('\n'), full.slice(0, -150), 'Backspace 150번 = 끝에서 150자(문단 경계 포함) 지움');
    await h.press('Control+Home');
    for (let i = 0; i < 200; i++) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, autoRepeat: i > 0 });
    }
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    await h.settle('↓ 반복', 15_000);
    eq((await h.cursor()).para, 200, '↓ 200번 → 200번째 문단');
    // 화면이 캐럿을 따라왔는가
    const vis = await h.page.evaluate(() => {
      const caret = document.querySelector('#scroll-container .caret, #scroll-container [class*="caret"]');
      const sc = document.getElementById('scroll-container');
      if (!caret) return null;
      const r = caret.getBoundingClientRect(); const s = sc.getBoundingClientRect();
      return r.top >= s.top - 2 && r.bottom <= s.bottom + 2;
    });
    ok(vis !== false, '캐럿이 화면 안에 있어야');
  }),

  T('쪽 경계에서 입력 — 쪽 끝 줄에서 Enter·타자·Backspace', async (h) => {
    await h.newDoc();
    for (let i = 0; i < 80; i++) { await h.page.keyboard.type(`L${i}`); await h.page.keyboard.press('Enter'); }
    await h.settle('80줄');
    // 첫 쪽 마지막 문단 찾기
    const last1 = await h.page.evaluate(() => {
      const { wasm } = window.__tses();
      let p = 0;
      while (p < 80 && wasm.getCursorRect(0, p + 1, 0).pageIndex === 0) p++;
      return p;
    });
    ok(last1 > 10 && last1 < 79, `첫 쪽 마지막 문단: ${last1}`);
    await h.page.evaluate((p) => window.__tses().ih.moveCursorTo({ sectionIndex: 0, paragraphIndex: p, charOffset: 0 }), last1);
    await h.press('End');
    await h.press('Enter');
    await h.type('boundary');
    const r = await h.page.evaluate((p) => window.__tses().wasm.getCursorRect(0, p, 0).pageIndex, last1 + 1);
    eq(r, 1, '쪽 끝에서 Enter 로 만든 문단은 둘째 쪽');
    const caretPage = await h.page.evaluate(() => window.__tses().ih.cursor.getRect()?.pageIndex);
    eq(caretPage, 1, '캐럿도 둘째 쪽');
    await h.press('Home');
    await h.press('Backspace');
    eq(await h.paraText(last1), `L${last1}boundary`, '둘째 쪽 첫 문단에서 Backspace 로 첫 쪽과 합치기');
    const caretPage2 = await h.page.evaluate(() => window.__tses().ih.cursor.getRect()?.pageIndex);
    eq(caretPage2, 0, '합친 뒤 캐럿은 첫 쪽');
    await h.press('Control+z'); await h.press('Control+z'); await h.press('Control+z');
    eq((await h.texts()).length, 81, '되돌리기');
  }),
];
