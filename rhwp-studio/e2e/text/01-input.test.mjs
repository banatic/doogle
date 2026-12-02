// 입력: 영문 타자, Enter/Shift+Enter/Backspace/Delete/Tab, 문단 합치기·나누기, 빈 문서 입력.
import { T, eq, ok, sleep } from './lib.mjs';

export default [
  T('빈 문서에 영문 타자 후 Enter 로 문단 나누기', async (h) => {
    await h.newDoc();
    ok(await h.focused(), '본문을 누른 뒤 편집 입력에 초점이 없다');
    await h.type('Hello world');
    eq(await h.texts(), ['Hello world'], '타자 결과');
    eq(await h.cursor(), { sec: 0, para: 0, off: 11, cell: false }, '타자 뒤 커서');
    await h.press('Enter');
    await h.type('Second');
    eq(await h.texts(), ['Hello world', 'Second'], 'Enter 뒤 새 문단');
    // 문단 중간에서 Enter → 나누기
    for (let i = 0; i < 3; i++) await h.press('ArrowLeft');
    await h.press('Enter');
    eq(await h.texts(), ['Hello world', 'Sec', 'ond'], '문단 중간 Enter');
    eq(await h.cursor(), { sec: 0, para: 2, off: 0, cell: false }, '나눈 뒤 커서는 새 문단 처음');
    // Backspace 로 합치기
    await h.press('Backspace');
    eq(await h.texts(), ['Hello world', 'Second'], '문단 처음 Backspace 로 합치기');
    eq(await h.cursor(), { sec: 0, para: 1, off: 3, cell: false }, '합친 뒤 커서');
    // 문단 끝 Delete 로 합치기
    await h.press('Home');
    await h.press('ArrowUp');
    await h.press('End');
    await h.press('Delete');
    eq(await h.texts(), ['Hello worldSecond'], '문단 끝 Delete 로 합치기');
    eq(await h.cursor(), { sec: 0, para: 0, off: 11, cell: false }, 'Delete 뒤 커서 그대로');
  }),

  T('Backspace·Delete 글자 지우기와 문서 처음·끝 경계', async (h) => {
    await h.newDoc();
    await h.type('abcdef');
    await h.press('Backspace');
    eq(await h.paraText(0), 'abcde', 'Backspace');
    await h.press('Home');
    await h.press('Delete');
    eq(await h.paraText(0), 'bcde', 'Delete');
    // 문서 처음 Backspace — 아무 일 없어야 하고 멈춤·오류 없어야
    await h.press('Backspace');
    eq(await h.texts(), ['bcde'], '문서 처음 Backspace 무시');
    await h.press('End');
    await h.press('Delete');
    eq(await h.texts(), ['bcde'], '문서 끝 Delete 무시');
    // 전부 지우기
    for (let i = 0; i < 6; i++) await h.press('Backspace');
    eq(await h.texts(), [''], '모두 지운 뒤 빈 문단');
    await h.type('x');
    eq(await h.texts(), ['x'], '지운 뒤 다시 입력');
  }),

  T('Shift+Enter 줄 나누기는 문단을 나누지 않는다', async (h) => {
    await h.newDoc();
    await h.type('line1');
    await h.press('Shift+Enter');
    await h.type('line2');
    const t = await h.texts();
    eq(t.length, 1, 'Shift+Enter 뒤 문단 수');
    ok(/^line1\nline2$/.test(t[0]), `강제 줄 나눔 문자가 하나 들어가야 한다: ${JSON.stringify(t[0])}`);
    await h.press('Home');
    const c = await h.cursor();
    eq(c.off, 6, 'Home 은 둘째 줄 처음(줄 나눔 뒤)');
    await h.press('Backspace');
    eq(await h.texts(), ['line1line2'], '줄 나눔 지우기');
  }),

  T('Tab 키는 탭 문자를 넣는다', async (h) => {
    await h.newDoc();
    await h.type('a');
    await h.press('Tab');
    await h.type('b');
    eq(await h.texts(), ['a\tb'], 'Tab 입력');
    ok(await h.focused(), 'Tab 뒤에도 초점이 편집 입력에 남아야 한다');
  }),

  T('빈 문단 여러 개 Enter·Backspace 왕복', async (h) => {
    await h.newDoc();
    for (let i = 0; i < 5; i++) await h.press('Enter');
    eq((await h.texts()).length, 6, 'Enter 5번 → 문단 6개');
    for (let i = 0; i < 5; i++) await h.press('Backspace');
    eq(await h.texts(), [''], 'Backspace 5번 → 문단 1개');
    eq(await h.cursor(), { sec: 0, para: 0, off: 0, cell: false }, '커서 처음');
  }),
];
