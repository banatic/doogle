// 커서·선택: 화살표, Home/End, Ctrl+화살표, Ctrl+Home/End, PageUp/Down, Shift 선택, 끌기, 두 번·세 번 누르기, Ctrl+A.
import { T, eq, ok, sleep } from './lib.mjs';

async function threeParas(h) {
  await h.newDoc();
  await h.type('alpha beta gamma');
  await h.press('Enter');
  await h.type('delta epsilon');
  await h.press('Enter');
  await h.type('zeta');
}

export default [
  T('화살표·Home/End·Ctrl+Home/End', async (h) => {
    await threeParas(h);
    eq(await h.cursor(), { sec: 0, para: 2, off: 4, cell: false }, '시작');
    await h.press('Control+Home');
    eq(await h.cursor(), { sec: 0, para: 0, off: 0, cell: false }, 'Ctrl+Home');
    await h.press('End');
    eq((await h.cursor()).off, 16, 'End');
    await h.press('ArrowRight');
    eq(await h.cursor(), { sec: 0, para: 1, off: 0, cell: false }, '문단 끝 → 다음 문단 처음');
    await h.press('ArrowLeft');
    eq(await h.cursor(), { sec: 0, para: 0, off: 16, cell: false }, '문단 처음 ← 앞 문단 끝');
    await h.press('ArrowDown');
    eq((await h.cursor()).para, 1, '↓');
    await h.press('ArrowDown');
    eq((await h.cursor()).para, 2, '↓↓');
    await h.press('ArrowDown');
    eq((await h.cursor()).para, 2, '마지막 줄에서 ↓ 는 그대로');
    await h.press('Control+End');
    eq(await h.cursor(), { sec: 0, para: 2, off: 4, cell: false }, 'Ctrl+End');
    await h.press('ArrowUp'); await h.press('ArrowUp'); await h.press('ArrowUp');
    eq((await h.cursor()).para, 0, '첫 줄에서 ↑ 는 그대로');
  }),

  T('Ctrl+←/→ 단어 이동, Ctrl+↑/↓ 문단 이동', async (h) => {
    await threeParas(h);
    await h.press('Control+Home');
    await h.press('Control+ArrowRight');
    const a = (await h.cursor()).off;
    ok(a === 6 || a === 5, `Ctrl+→ 는 다음 단어 처음(6) 또는 단어 끝(5): ${a}`);
    await h.press('Control+ArrowRight');
    const b = (await h.cursor()).off;
    ok(b > a && b <= 11, `Ctrl+→ 두 번: ${b}`);
    await h.press('Control+ArrowLeft');
    eq((await h.cursor()).off, a, 'Ctrl+← 되돌아옴');
    await h.press('Control+ArrowDown');
    eq((await h.cursor()).para, 1, 'Ctrl+↓ 다음 문단');
    await h.press('Control+ArrowUp');
    const c = await h.cursor();
    ok(c.para === 0 || (c.para === 1 && c.off === 0), `Ctrl+↑: ${JSON.stringify(c)}`);
  }),

  T('Shift 선택과 선택 지우기', async (h) => {
    await threeParas(h);
    await h.press('Control+Home');
    await h.press('Shift+End');
    eq(await h.selection(), { start: { para: 0, off: 0 }, end: { para: 0, off: 16 } }, 'Shift+End');
    await h.press('Shift+ArrowDown');
    const s = await h.selection();
    eq(s.end.para, 1, 'Shift+↓ 로 다음 문단까지');
    await h.press('Shift+Control+End');
    eq(await h.selection(), { start: { para: 0, off: 0 }, end: { para: 2, off: 4 } }, 'Shift+Ctrl+End');
    await h.press('Shift+Control+Home');
    eq(await h.selection(), null, 'anchor 로 되돌아오면 선택 없음');
    await h.press('Shift+ArrowRight'); await h.press('Shift+ArrowRight');
    await h.press('Delete');
    eq(await h.paraText(0), 'pha beta gamma', '선택 Delete');
    // 문단 넘는 선택 Backspace
    await h.press('End');
    await h.press('Shift+ArrowDown');
    await h.press('Backspace');
    const t = await h.texts();
    ok(t.length === 2, `문단 넘는 선택 지우기 뒤 문단 수: ${JSON.stringify(t)}`);
    await h.press('Control+z');
    eq((await h.texts()).length, 3, '되돌리기로 문단 복원');
  }),

  T('선택 위에 타자하면 바뀐다(문단 넘는 선택 포함)', async (h) => {
    await threeParas(h);
    await h.press('Control+Home');
    await h.press('Control+Shift+ArrowRight'); // 단어 선택
    await h.type('X');
    const t = await h.paraText(0);
    ok(t.startsWith('X') && !t.startsWith('Xalpha'), `단어 선택 바꾸기: ${t}`);
    const beforeAll = await h.texts();
    await h.press('Control+a');
    await h.type('Y');
    eq(await h.texts(), ['Y'], 'Ctrl+A 뒤 타자 → 전체 바뀜');
    // 선택 바꾸기 입력은 "글자 넣기 + 선택 지우기" 두 단계로 되돌린다(upstream 설계) — 최대 두 번
    await h.press('Control+z');
    if ((await h.texts()).length !== 3) await h.press('Control+z');
    eq(await h.texts(), beforeAll, '되돌리기로 Ctrl+A 전 상태');
  }),

  T('마우스 끌기 선택·두 번·세 번 누르기', async (h) => {
    await threeParas(h);
    const p0 = await h.pointOf({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 });
    const p1 = await h.pointOf({ sectionIndex: 0, paragraphIndex: 1, charOffset: 5 });
    await h.page.mouse.move(p0.x + 1, p0.y + p0.h / 2);
    await h.page.mouse.down();
    await h.page.mouse.move((p0.x + p1.x) / 2, (p0.y + p1.y) / 2 + 3, { steps: 4 });
    await h.page.mouse.move(p1.x + 1, p1.y + p1.h / 2, { steps: 4 });
    await h.page.mouse.up();
    await h.settle('끌기 선택');
    const s = await h.selection();
    ok(s && s.start.para === 0 && s.start.off === 0 && s.end.para === 1 && Math.abs(s.end.off - 5) <= 1, `끌기 선택: ${JSON.stringify(s)}`);
    // 두 번 누르기 → 단어
    const w = await h.pointOf({ sectionIndex: 0, paragraphIndex: 0, charOffset: 8 });
    await h.multiClick(w.x, w.y + w.h / 2, 2);
    const s2 = await h.selection();
    eq(s2, { start: { para: 0, off: 6 }, end: { para: 0, off: 10 } }, '두 번 누르기 → 낱말 "beta"');
    // 세 번 누르기 → 문단
    await h.multiClick(w.x, w.y + w.h / 2, 3);
    eq(await h.selection(), { start: { para: 0, off: 0 }, end: { para: 0, off: 16 } }, '세 번 누르기 → 문단');
    // 한 번 누르면 선택이 풀린다
    await h.multiClick(w.x, w.y + w.h / 2, 1);
    eq(await h.selection(), null, '한 번 누르기로 선택 해제');
    // 선택한 낱말 위에 타자하면 바뀐다
    await h.multiClick(w.x, w.y + w.h / 2, 2);
    await h.type('BETA');
    eq(await h.paraText(0), 'alpha BETA gamma', '두 번 눌러 고른 낱말 바꾸기');
    // 한글 낱말
    await h.press('End');
    await h.press('Space');
    await h.composeSyllables(['ㅎ', '하', '한'], '한');
    await h.composeSyllables(['ㄱ', '그', '글'], '글');
    const k = await h.pointOf({ sectionIndex: 0, paragraphIndex: 0, charOffset: 17 });
    await h.multiClick(k.x + 2, k.y + k.h / 2, 2);
    eq(await h.selection(), { start: { para: 0, off: 17 }, end: { para: 0, off: 19 } }, '한글 낱말 선택');
    ok(await h.focused(), '마우스 뒤 편집 입력 초점');
  }),

  T('Shift+누르기로 선택 넓히기', async (h) => {
    await threeParas(h);
    await h.press('Control+Home');
    const p = await h.pointOf({ sectionIndex: 0, paragraphIndex: 2, charOffset: 2 });
    await h.page.keyboard.down('Shift');
    await h.page.mouse.click(p.x, p.y + p.h / 2);
    await h.page.keyboard.up('Shift');
    await h.settle('Shift+클릭');
    const s = await h.selection();
    ok(s && s.start.para === 0 && s.start.off === 0 && s.end.para === 2 && Math.abs(s.end.off - 2) <= 1, `Shift+클릭: ${JSON.stringify(s)}`);
  }),

  T('여러 쪽 문서 PageDown/PageUp·쪽 넘는 선택', async (h) => {
    await h.newDoc();
    // 60 문단 → 2쪽 이상
    for (let i = 0; i < 60; i++) {
      await h.page.keyboard.type(`line ${i}`);
      await h.page.keyboard.press('Enter');
    }
    await h.settle('60 문단 입력');
    const pages = await h.pageCount();
    ok(pages >= 2, `2쪽 이상이어야: ${pages}`);
    await h.press('Control+Home');
    const top0 = await h.page.evaluate(() => document.getElementById('scroll-container').scrollTop);
    await h.press('PageDown');
    await sleep(200);
    const top1 = await h.page.evaluate(() => document.getElementById('scroll-container').scrollTop);
    ok(top1 > top0, `PageDown 은 화면을 내린다: ${top0} → ${top1}`);
    await h.press('PageUp');
    await sleep(200);
    const top2 = await h.page.evaluate(() => document.getElementById('scroll-container').scrollTop);
    ok(top2 < top1, `PageUp 은 화면을 올린다: ${top1} → ${top2}`);
    await h.press('Control+Home');
    await h.press('Shift+Control+End');
    const s = await h.selection();
    eq(s?.end.para, 60, '쪽 넘는 선택 끝');
    await h.press('Delete');
    eq(await h.texts(), [''], '쪽 넘는 선택 지우기');
    eq(await h.pageCount(), 1, '지운 뒤 1쪽');
    await h.press('Control+z');
    eq((await h.texts()).length, 61, '되돌리기');
    ok((await h.pageCount()) >= 2, '되돌린 뒤 쪽 수');
  }),
];
