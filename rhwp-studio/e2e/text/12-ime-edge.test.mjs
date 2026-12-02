// 한글 조합 가장자리: 조합 중 Ctrl+Z, 문단 넘는 선택 위 조합, 조합 중 Esc·Tab, 쪽 경계 조합, 굵게 문단 사이 조합.
import { T, eq, ok, sleep } from './lib.mjs';

export default [
  T('조합 중 Ctrl+Z — 문서가 깨지지 않고 되돌리기·다시 하기가 맞는다', async (h) => {
    await h.newDoc();
    await h.type('ab'); await sleep(350);
    await h.compose('ㄱ'); await h.compose('가');
    await h.imeKeyDown('KeyZ', 2);
    await h.commit('가');
    await h.imeKeyUp('KeyZ', 'z', 90, 2);
    await h.settle('조합 중 Ctrl+Z');
    const t = (await h.texts())[0];
    ok(t === 'ab가' || t === 'ab' || t === '가' || t === '', `조합 중 Ctrl+Z 뒤: ${JSON.stringify(t)}`);
    for (let i = 0; i < 6 && await h.page.evaluate(() => window.__tses().ih.canUndo()); i++) await h.press('Control+z');
    eq(await h.texts(), [''], '모두 되돌리면 빈 문서');
    for (let i = 0; i < 6 && await h.page.evaluate(() => window.__tses().ih.canRedo()); i++) await h.press('Control+y');
    eq(await h.texts(), [t], '모두 다시 하면 그 상태');
  }),

  T('문단 넘는 선택 위에서 조합 — 지우고 한 글자로', async (h) => {
    await h.newDoc();
    await h.type('first');
    await h.press('Enter');
    await h.type('second');
    await h.press('Enter');
    await h.type('third');
    await h.press('Control+Home');
    await h.press('ArrowRight'); await h.press('ArrowRight');
    await h.press('Shift+ArrowDown'); await h.press('Shift+ArrowDown');
    const s = await h.selection();
    eq([s.start.para, s.start.off, s.end.para], [0, 2, 2], '세 문단 걸친 선택');
    await h.composeSyllables(['ㄱ', '가'], '가');
    await h.settle('선택 위 조합');
    eq(await h.texts(), [`fi가${'third'.slice(s.end.off)}`], '세 문단 걸친 선택 바꾸기');
    await h.press('Control+z');
    if ((await h.texts()).length !== 3) await h.press('Control+z');
    eq(await h.texts(), ['first', 'second', 'third'], '되돌리기');
  }),

  T('조합 중 Tab·Esc — 조합 글자 보존', async (h) => {
    await h.newDoc();
    await h.compose('ㄱ'); await h.compose('가');
    await h.imeKeyDown('Tab');
    await h.commit('가');
    await h.imeKeyUp('Tab', 'Tab', 9);
    await h.settle('조합 중 Tab');
    const t1 = (await h.texts())[0];
    ok(t1 === '가\t' || t1 === '가', `조합 중 Tab: ${JSON.stringify(t1)}`);
    ok(await h.focused(), 'Tab 뒤 편집 초점 유지');
    await h.compose('ㄴ'); await h.compose('나');
    await h.imeKeyDown('Escape');
    await h.commit('나');
    await h.imeKeyUp('Escape', 'Escape', 27);
    await h.settle('조합 중 Esc');
    ok((await h.texts())[0].endsWith('나'), `조합 중 Esc 뒤 글자 보존: ${(await h.texts())[0]}`);
    await h.type('x');
    ok((await h.texts())[0].endsWith('나x'), 'Esc 뒤 이어 타자');
  }),

  T('굵게 글자 사이에서 조합 — 앞 글자 서식을 잇는다', async (h) => {
    await h.newDoc();
    await h.type('AB');
    await h.press('Home');
    await h.chord('Shift+End');
    await h.press('Control+b');
    await h.press('Home');
    await h.press('ArrowRight');
    await h.composeSyllables(['ㄱ', '가'], '가');
    await h.settle('사이 조합');
    eq(await h.paraText(0), 'A가B', '글');
    eq((await h.charAt(0, 1)).bold, true, '굵은 글자 사이 조합은 굵게');
  }),

  T('쪽 경계 넘는 조합 — 쪽 끝 줄 끝에서 줄이 넘어가도 글자 보존', async (h) => {
    await h.newDoc();
    // 한 문단을 첫 쪽 끝까지 채운다
    for (let i = 0; i < 44; i++) { await h.page.keyboard.type(`row ${i}`); await h.page.keyboard.press('Enter'); }
    await h.settle('채우기');
    const lastOnPage0 = await h.page.evaluate(() => {
      const { wasm } = window.__tses();
      const n = wasm.getParagraphCount(0);
      let p = 0;
      while (p + 1 < n && wasm.getCursorRect(0, p + 1, 0).pageIndex === 0) p++;
      return p;
    });
    await h.page.evaluate((p) => window.__tses().ih.moveCursorTo({ sectionIndex: 0, paragraphIndex: p, charOffset: 0 }), lastOnPage0);
    await h.press('End');
    // 줄이 넘칠 만큼 한글 조합
    let expect = await h.paraText(lastOnPage0);
    for (let i = 0; i < 60; i++) {
      await h.compose('ㄱ'); await h.compose('가'); await h.commit('가');
      expect += '가';
    }
    await h.settle('쪽 끝 조합', 10_000);
    eq(await h.paraText(lastOnPage0), expect, '쪽 넘어간 조합 글 보존');
    const pg = await h.page.evaluate(() => window.__tses().ih.cursor.getRect()?.pageIndex);
    ok(pg >= 0, '캐럿 쪽');
  }),
];
