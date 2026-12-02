// 한글 조합(CDP Input.imeSetComposition / Input.insertText) — 조합 중 커서 이동·Backspace·마우스·단축키 포함.
import { T, eq, ok, sleep } from './lib.mjs';

/** 두벌식 '한글' 입력 흉내 */
async function typeHangeul(h) {
  await h.composeSyllables(['ㅎ', '하', '한'], '한');
  await h.composeSyllables(['ㄱ', '그', '글'], '글');
}

export default [
  T('한글 조합 기본 — 음절 확정과 띄어쓰기', async (h) => {
    await h.newDoc();
    await typeHangeul(h);
    await h.settle('한글 조합');
    eq(await h.texts(), ['한글'], '조합 결과');
    eq((await h.cursor()).off, 2, '조합 뒤 커서');
    await h.press('Space');
    await h.composeSyllables(['ㅇ', '이', '입'], '입');
    await h.composeSyllables(['ㄹ', '려'], '려');
    await h.composeSyllables(['ㄱ', '구', '국'], '국');
    // '국' 다음 모음이 오면 받침이 넘어간다 — 확정 '구', 새 조합 '기'
    await h.compose('국');
    await h.commit('구');
    await h.composeSyllables(['기'], '기');
    await h.settle('받침 넘김');
    eq(await h.texts(), ['한글 입려국구기'], '받침 넘김 뒤 결과');
  }),

  T('조합 중 Enter — 조합 글자 보존, 다음 Enter 는 문단을 나눈다', async (h) => {
    await h.newDoc();
    await h.compose('ㅎ'); await h.compose('하'); await h.compose('한');
    await h.imeKeyDown('Enter');
    await h.commit('한');
    await h.imeKeyUp('Enter', 'Enter', 13);
    await h.settle('조합 중 Enter');
    // upstream 은 "조합 확정 Enter 는 줄바꿈을 넣지 않는다"로 정했다(input-handler-text.ts processPendingNav).
    // 한컴은 확정과 함께 문단을 나눈다 — 설계 판단이라 FINDINGS 에 적고 여기서는 손실·중복만 본다.
    const t = await h.texts();
    eq(t.join('|').replace(/\|$/, ''), '한', '조합 글자 한 번만');
    await h.press('Enter');
    await h.type('x');
    eq((await h.texts()).slice(-2).join('|'), t.length === 1 ? '한|x' : '|x', '다음 Enter 는 문단을 나눈다');
  }),

  T('조합 중 ← — 확정 뒤 한 칸 왼쪽', async (h) => {
    await h.newDoc();
    await h.type('ab');
    await h.compose('ㅎ'); await h.compose('한');
    await h.imeKeyDown('ArrowLeft');
    await h.commit('한');
    await h.imeKeyUp('ArrowLeft', 'ArrowLeft', 37);
    await h.settle('조합 중 ←');
    eq(await h.texts(), ['ab한'], '확정 글');
    eq((await h.cursor()).off, 2, '확정 뒤 ← 로 "한" 앞');
    await h.type('X');
    eq(await h.texts(), ['abX한'], '그 자리에 입력');
  }),

  T('조합 중 Backspace — 조합 글자만 줄고 빈 조합이면 앞 글자 보존', async (h) => {
    await h.newDoc();
    await h.type('ab');
    await h.compose('ㅎ'); await h.compose('하'); await h.compose('한');
    // IME 가 Backspace 를 먹고 조합을 줄인다
    for (const next of ['하', 'ㅎ', '']) {
      await h.imeKeyDown('Backspace');
      await h.compose(next);
      await h.imeKeyUp('Backspace', 'Backspace', 8);
      await sleep(30);
    }
    await h.settle('조합 중 Backspace');
    eq(await h.texts(), ['ab'], '조합을 모두 지운 뒤 앞 글자 보존');
    eq((await h.cursor()).off, 2, '커서');
    await h.press('Backspace');
    eq(await h.texts(), ['a'], '조합 끝난 뒤 Backspace 는 앞 글자 지움');
    await h.press('Control+z');
    eq(await h.texts(), ['ab'], '되돌리기');
  }),

  T('조합 중 마우스 클릭 — 조합 확정 후 클릭 자리로', async (h) => {
    await h.newDoc();
    await h.type('hello world');
    await h.press('Enter');
    await h.type('second');
    await h.compose('ㄱ'); await h.compose('가');
    const pt = await h.pointOf({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 });
    // Windows Chrome 은 마우스 누름에서 조합을 먼저 확정한 뒤 mousedown 을 보낸다
    // (헤드리스 CDP IME 는 그것을 하지 않으므로 확정을 직접 보낸다).
    await h.commit('가');
    await h.page.mouse.click(pt.x + 1, pt.y + pt.h / 2);
    await sleep(200);
    await h.settle('조합 중 클릭');
    const t = await h.texts();
    eq(t, ['hello world', 'second가'], '조합 글자는 원래 자리에 한 번만');
    await h.type('Z');
    const t2 = await h.texts();
    eq(t2, ['Zhello world', 'second가'], '클릭한 자리(첫 문단 처음)에 다음 입력');
  }),

  T('조합 중 Ctrl+B — 조합 글자 보존, 다음 입력 굵게', async (h) => {
    await h.newDoc();
    await h.compose('ㄱ'); await h.compose('가');
    await h.imeKeyDown('KeyB', 2);
    await h.commit('가');
    await h.imeKeyUp('KeyB', 'b', 66, 2);
    await h.settle('조합 중 Ctrl+B');
    eq(await h.texts(), ['가'], '조합 글자 보존(중복·손실 없음)');
    await h.type('x');
    eq(await h.texts(), ['가x'], '다음 입력');
    const cx = await h.charAt(0, 1);
    ok(cx.bold === true, `Ctrl+B 뒤 입력은 굵게여야 한다: ${JSON.stringify({ bold: cx.bold })}`);
  }),

  T('선택 위에서 조합 시작 — 선택을 바꾸고 한 번에 되돌린다', async (h) => {
    await h.newDoc();
    await h.type('abcdef');
    await h.press('Home');
    for (let i = 0; i < 3; i++) await h.press('Shift+ArrowRight');
    eq(await h.selection(), { start: { para: 0, off: 0 }, end: { para: 0, off: 3 } }, '선택');
    await h.composeSyllables(['ㄱ', '가'], '가');
    await h.settle('선택 위 조합');
    eq(await h.texts(), ['가def'], '선택 바꾸기');
    await h.press('Control+z');
    const after = await h.texts();
    // 한컴: 조합 입력 되돌리기 → 선택 삭제 전 상태까지
    ok(after[0] === 'abcdef' || after[0] === 'def', `되돌리기 결과: ${after[0]}`);
    if (after[0] === 'def') await h.press('Control+z');
    eq(await h.texts(), ['abcdef'], '되돌리면 원래 글');
    await h.press('Control+y');
    if ((await h.texts())[0] === 'def') await h.press('Control+y');
    eq(await h.texts(), ['가def'], '다시 하기');
  }),

  T('한글 조합 입력 되돌리기·다시 하기', async (h) => {
    await h.newDoc();
    await typeHangeul(h);
    await h.press('Space');
    await typeHangeul(h);
    await h.settle('입력');
    eq(await h.texts(), ['한글 한글'], '입력');
    for (let i = 0; i < 10 && (await h.texts())[0] !== ''; i++) await h.press('Control+z');
    eq(await h.texts(), [''], '모두 되돌림');
    for (let i = 0; i < 10 && (await h.texts())[0] !== '한글 한글'; i++) await h.press('Control+y');
    eq(await h.texts(), ['한글 한글'], '모두 다시 함');
  }),

  T('문단 처음에서 조합 — 앞 문단과 섞이지 않는다', async (h) => {
    await h.newDoc();
    await h.type('first');
    await h.press('Enter');
    await h.type('second');
    await h.press('Home');
    await typeHangeul(h);
    await h.settle('문단 처음 조합');
    eq(await h.texts(), ['first', '한글second'], '결과');
    await h.press('Home');
    await h.press('Backspace');
    eq(await h.texts(), ['first한글second'], '합치기');
  }),
];
