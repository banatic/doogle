// 무거운 편집: 아주 긴 문단, 큰 문서 전체 선택 서식, 전체 지우기·되돌리기, Ctrl+Z 반복, 모양 복사, 낱말 지우기, 수정 모드.
import { T, eq, ok, sleep } from './lib.mjs';

async function paste(h, text, label = '붙여 넣기', budget = 60_000) {
  const t0 = Date.now();
  await h.page.evaluate((d) => {
    const dt = new DataTransfer(); dt.setData('text/plain', d);
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
  await h.settle(label, budget);
  return Date.now() - t0;
}
async function timed(h, fn, label, budget = 30_000) {
  const t0 = Date.now();
  await fn();
  await h.settle(label, budget);
  return Date.now() - t0;
}

export default [
  T('아주 긴 문단(2만 자) — 처음에서 타자 지연', async (h) => {
    await h.newDoc();
    const long = '가나다라 마바사아 abc def '.repeat(1000);
    const ms = await paste(h, long, '긴 문단');
    console.log(`    [측정] 2만 자 한 문단 붙여 넣기 ${ms}ms, ${await h.pageCount()}쪽`);
    await h.press('Control+Home');
    const lat = [];
    for (const ch of 'xyzxyzxyzx') {
      const t0 = Date.now();
      await h.page.keyboard.press(ch);
      await h.alive('긴 문단 타자', 10_000);
      lat.push(Date.now() - t0);
    }
    console.log(`    [측정] 긴 문단 처음 타자 지연 max ${Math.max(...lat)}ms avg ${Math.round(lat.reduce((a, b) => a + b) / lat.length)}ms`);
    ok((await h.paraText(0)).startsWith('xyzxyzxyzx가나다라'), '타자 결과');
    ok(Math.max(...lat) < 1500, `긴 문단 타자 지연 1.5초 넘음: ${Math.max(...lat)}ms`);
  }),

  T('100쪽 문서 전체 선택 → 굵게·크기·지우기·되돌리기', async (h) => {
    await h.newDoc();
    const big = Array.from({ length: 4500 }, (_, i) => `${i} 가나다라마바사 The quick brown fox jumps`).join('\n');
    await paste(h, big, '큰 문서');
    const pages = await h.pageCount();
    await h.press('Control+a');
    const tb = await timed(h, () => h.chord('Control+b'), '전체 굵게');
    console.log(`    [측정] ${pages}쪽 전체 굵게 ${tb}ms`);
    eq((await h.charAt(4499, 3)).bold, true, '끝 문단 굵게');
    eq((await h.charAt(0, 0)).bold, true, '첫 문단 굵게');
    const ts = await timed(h, () => h.chord('Control+]'), '전체 크기 키우기');
    console.log(`    [측정] 전체 크기 키우기 ${ts}ms → ${await h.pageCount()}쪽`);
    ok((await h.charAt(2000, 0)).fontSize > 1000, '크기 커짐');
    const td = await timed(h, () => h.chord('Delete'), '전체 지우기');
    console.log(`    [측정] 전체 지우기 ${td}ms`);
    eq(await h.texts(), [''], '전체 지운 뒤 빈 문서');
    eq(await h.pageCount(), 1, '1쪽');
    const tu = await timed(h, () => h.chord('Control+z'), '지우기 되돌리기');
    console.log(`    [측정] 전체 지우기 되돌리기 ${tu}ms`);
    eq((await h.texts()).length, 4500, '되돌린 뒤 문단 수');
    eq((await h.charAt(4499, 3)).bold, true, '되돌린 뒤 서식 유지');
    await h.chord('Control+z'); await h.settle('크기 되돌리기', 30_000);
    await h.chord('Control+z'); await h.settle('굵게 되돌리기', 30_000);
    eq((await h.charAt(4499, 3)).bold, false, '굵게까지 되돌림');
    eq((await h.charAt(2000, 0)).fontSize, 1000, '크기까지 되돌림');
    ok(Math.max(tb, ts, td, tu) < 15_000, `전체 서식·지우기 한 번이 15초 넘음: ${tb}/${ts}/${td}/${tu}`);
  }),

  T('1000문단 전체 선택 → 스타일·문단 번호·정렬 — 멈추지 않는다', async (h) => {
    await h.newDoc();
    await paste(h, Array.from({ length: 1000 }, (_, i) => `${i} 가나다라마바사 The quick brown fox`).join('\n'), '1000문단');
    const opts = await h.page.$$eval('#style-name option', (os) => os.map((o) => ({ v: o.value, t: o.textContent.trim() })));
    const target = opts.find((o) => /개요\s*1/.test(o.t)) ?? opts[2];
    await h.press('Control+a');
    const ts = await timed(h, () => h.page.select('#style-name', target.v), '전체 스타일');
    console.log(`    [측정] 1000문단 스타일 ${ts}ms`);
    const ids = await h.page.evaluate(() => {
      const { wasm } = window.__tses();
      return [0, 500, 999].map((p) => wasm.getStyleAt(0, p).id);
    });
    eq(ids, [Number(target.v), Number(target.v), Number(target.v)], '모든 문단에 스타일');
    await h.press('Control+a');
    const tn = await timed(h, () => h.exec('format:toggle-numbering'), '전체 번호');
    console.log(`    [측정] 1000문단 번호 ${tn}ms`);
    const tu = await timed(h, () => h.chord('Control+z'), '번호 되돌리기');
    const tu2 = await timed(h, () => h.chord('Control+z'), '스타일 되돌리기');
    console.log(`    [측정] 되돌리기 ${tu}ms / ${tu2}ms`);
    eq(await h.page.evaluate(() => window.__tses().wasm.getStyleAt(0, 999).id), 0, '스타일 되돌림');
    ok(Math.max(ts, tn, tu, tu2) < 15_000, `한 동작이 15초 넘음: ${ts}/${tn}/${tu}/${tu2}`);
  }),

  T('Ctrl+Z 자동 반복 — 수백 단계를 몰아 되돌려도 상태가 맞다', async (h) => {
    await h.newDoc();
    for (let i = 0; i < 60; i++) { await h.page.keyboard.type(`w${i} `); await sleep(320); }
    await h.settle('60단계 입력', 10_000);
    const full = await h.texts();
    const cdp = await h.cdp();
    // 타자 병합(300ms) 단위는 CPU 경합에 따라 갈린다 — 기록이 다 없어질 때까지 자동 반복을 이어 간다
    const repeatKey = async (key, code, vk, until) => {
      for (let round = 0; round < 6 && !(await until()); round++) {
        for (let i = 0; i < 80; i++) {
          await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers: 2, autoRepeat: i > 0 });
        }
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: 2 });
        await h.settle(`Ctrl+${key} 반복`, 15_000);
      }
    };
    await repeatKey('z', 'KeyZ', 90, () => h.page.evaluate(() => !window.__tses().ih.canUndo()));
    eq(await h.texts(), [''], '모두 되돌림');
    await repeatKey('y', 'KeyY', 89, () => h.page.evaluate(() => !window.__tses().ih.canRedo()));
    eq(await h.texts(), full, '모두 다시 함');
  }),

  T('Ctrl+Backspace·Ctrl+Delete 낱말 지우기', async (h) => {
    await h.newDoc();
    await h.type('one two three four');
    await h.press('Control+Backspace');
    eq(await h.paraText(0), 'one two three ', 'Ctrl+Backspace');
    await h.press('Control+Home');
    await h.press('Control+Delete');
    const t = await h.paraText(0);
    ok(t === 'two three ' || t === ' two three ', `Ctrl+Delete: ${JSON.stringify(t)}`);
    await h.press('Control+z');
    eq(await h.paraText(0), 'one two three ', '되돌리기');
  }),

  T('모양 복사(Alt+C) — 굵게·크기를 다른 글자에 입힌다', async (h) => {
    await h.newDoc();
    await h.type('source target');
    await h.press('Home');
    for (let i = 0; i < 6; i++) await h.chord('Shift+ArrowRight');
    await h.press('Control+b');
    await h.press('Control+]');
    await h.press('Home');
    await h.press('ArrowRight');
    await h.press('Alt+c');           // 모양 복사(캐럿 자리 글자 모양)
    await sleep(200);
    // 한컴: 모양 복사 창이 뜨면 확인
    const dlg = await h.page.$('.dialog-wrap .dialog-btn-primary');
    if (dlg && await dlg.evaluate((b) => b.offsetParent !== null)) { await dlg.click(); await h.settle('모양 복사 창 확인'); }
    await h.press('End');
    for (let i = 0; i < 6; i++) await h.chord('Shift+ArrowLeft');
    await h.press('Alt+c');           // 선택에 붙이기
    await sleep(200);
    const dlg2 = await h.page.$('.dialog-wrap .dialog-btn-primary');
    if (dlg2 && await dlg2.evaluate((b) => b.offsetParent !== null)) { await dlg2.click(); await h.settle('모양 붙이기 창 확인'); }
    await h.settle('모양 붙이기');
    const c = await h.charAt(0, 8);
    ok(c.bold === true, `모양 복사로 굵게: ${JSON.stringify({ bold: c.bold, size: c.fontSize })}`);
    eq(c.fontSize, (await h.charAt(0, 0)).fontSize, '크기도 같다');
  }),

  T('수정(겹쳐 쓰기) 모드 — Insert 로 켜고 덮어 쓴다', async (h) => {
    await h.newDoc();
    await h.type('abcdef');
    await h.press('Home');
    await h.press('Insert');
    await h.type('XY');
    eq(await h.paraText(0), 'XYcdef', '겹쳐 쓰기');
    await h.composeSyllables(['ㄱ', '가'], '가');
    await h.settle('겹쳐 쓰기 조합');
    eq(await h.paraText(0), 'XY가def', '조합도 겹쳐 쓰기');
    await h.press('Insert');
    await h.type('Z');
    eq(await h.paraText(0), 'XY가Zdef', '삽입 모드로 돌아옴');
    // 되돌리기 사슬이 겹쳐 쓴 상태들을 거쳐 'abcdef' 로 돌아와야 한다(덮인 글자 복원)
    const chain = [];
    for (let i = 0; i < 8 && await h.page.evaluate(() => window.__tses().ih.canUndo()); i++) {
      await h.press('Control+z');
      chain.push(await h.paraText(0));
    }
    ok(chain.includes('abcdef'), `되돌리기 사슬에 'abcdef' 가 있어야: ${JSON.stringify(chain)}`);
    ok(!chain.some((t) => t !== '' && !['XY가def', 'XYcdef', 'abcdef'].includes(t)), `되돌리기 중 엉뚱한 상태: ${JSON.stringify(chain)}`);
  }),
];
