// 단축키 매핑 — 한글 자판(IME 가 가져간 키: keyCode 229 · key 'Process')에서의 코드 단축키와 조합 중 Ctrl 단축키,
// 숫자판 개요 수준, 한컴의 원래 정렬 키.
import { T, eq, ok, sleep } from './lib.mjs';

const align = async (h, p) => (await h.paraAt(p)).alignment;
const modalOpen = (h) => h.page.evaluate(() => !!document.querySelector('.modal-overlay, dialog[open]'));

export default [
  T('한글 자판의 Ctrl+K,B — 책갈피 대화상자가 열리고 자모가 문서에 들어가지 않는다', async (h) => {
    await h.newDoc();
    await h.type('abc');
    await h.press('Control+k');
    // 한글 자판에서 수정자 없이 누른 B 는 IME 가 먼저 가져간다
    await h.imeKeyDown('KeyB');
    await sleep(300);
    ok(await modalOpen(h), '책갈피 대화상자가 열려야 한다');
    await h.press('Escape');
    await sleep(200);
    await h.settle('Ctrl+K,B');
    eq(await h.texts(), ['abc'], '문서 글은 그대로');
  }),

  T('한글 자판의 Ctrl+G,C — 뒤따르는 조합 글자를 문서에 넣지 않고, 다음 입력은 정상', async (h) => {
    await h.newDoc();
    await h.type('abc');
    await h.press('Control+g');
    await h.imeKeyDown('KeyC');
    // 실제 IME 는 keydown 을 막아도 조합을 이어 낸다
    await h.compose('ㅊ');
    await h.commit('ㅊ');
    await h.imeKeyUp('KeyC', 'c', 67);
    await h.settle('Ctrl+G,C');
    eq(await h.texts(), ['abc'], '코드 단축키의 둘째 키는 글자로 들어가지 않는다');
    // 다음 글자 — 실제 IME 는 조합 앞에 keydown(Process)을 먼저 낸다
    await h.imeKeyDown('KeyR');
    await h.composeSyllables(['ㄱ', '가'], '가');
    await h.imeKeyUp('KeyR', 'r', 82);
    await h.settle('다음 조합');
    eq(await h.texts(), ['abc가'], '다음 조합 입력은 정상');
  }),

  T('코드 단축키 — Shift 를 먼저 눌러도 기다림이 깨지지 않고, 없는 둘째 키는 글자로 들어간다', async (h) => {
    await h.newDoc();
    await h.press('Control+k');
    await h.page.keyboard.down('Shift');
    await h.page.keyboard.press('KeyB');
    await h.page.keyboard.up('Shift');
    await sleep(300);
    ok(await modalOpen(h), 'Ctrl+K, Shift+B 로도 책갈피');
    await h.press('Escape');
    await sleep(200);
    await h.press('Control+k');
    await h.type('x');
    eq(await h.texts(), ['x'], '묶이지 않은 둘째 키는 그냥 글자');
  }),

  T('조합 중 Ctrl+Shift+L · Ctrl+Shift+R — 조합 글자 보존, 정렬 적용', async (h) => {
    await h.newDoc();
    await h.press('Control+Shift+R');
    eq(await align(h, 0), 'right', 'Ctrl+Shift+R 오른쪽(한컴의 원래 키)');
    await h.compose('ㄱ'); await h.compose('가');
    await h.imeKeyDown('KeyL', 2 | 8);
    await h.commit('가');
    await h.imeKeyUp('KeyL', 'L', 76, 2 | 8);
    await h.settle('조합 중 Ctrl+Shift+L');
    eq(await h.texts(), ['가'], '조합 글자 보존');
    eq(await align(h, 0), 'left', '조합 중 Ctrl+Shift+L 왼쪽');
    await h.press('Control+Shift+C');
    eq(await align(h, 0), 'center', 'Ctrl+Shift+C 가운데');
  }),

  T('조합 중 Ctrl+Z 는 보내지 않는다 — 조합 글자가 깨지지 않는다', async (h) => {
    await h.newDoc();
    await h.type('abc');
    await h.compose('ㄱ'); await h.compose('가');
    await h.imeKeyDown('KeyZ', 2);
    await h.commit('가');
    await h.imeKeyUp('KeyZ', 'z', 90, 2);
    await h.settle('조합 중 Ctrl+Z');
    eq(await h.texts(), ['abc가'], '글이 그대로');
  }),

  T('한컴의 원래 키 — Ctrl+J 쪽 나누기, Ctrl+N,T 표 만들기, Ctrl+F10 문자표', async (h) => {
    await h.newDoc();
    await h.type('abc');
    const before = await h.pageCount();
    await h.press('Control+j');
    await h.settle('Ctrl+J');
    eq(await h.pageCount(), before + 1, 'Ctrl+J 로 쪽이 나뉜다');
    await h.press('Control+n');
    await h.press('t');
    await sleep(300);
    // 표 만들기는 먼저 격자 팝업(role=dialog)을 연다
    ok(await h.page.evaluate(() => !!document.querySelector('[role="dialog"] [data-row]')), 'Ctrl+N,T 로 표 만들기 격자');
    await h.press('Escape');
    await sleep(200);
    await h.press('Control+F10');
    await sleep(300);
    ok(await modalOpen(h), 'Ctrl+F10 으로 문자표');
    await h.press('Escape');
    await sleep(200);
    await h.settle('한컴 키');
    ok(!(await h.texts()).join('').includes('t'), '둘째 키 t 는 글자로 들어가지 않는다');
  }),
];
