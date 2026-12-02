// 되돌리기·다시 하기 깊게 — 30단계 넘게 섞은 동작 뒤 전부 되돌려 처음과 같은지, 전부 다시 해서 끝과 같은지.
import { T, ok, sameSnapshot, sleep } from './lib.mjs';
import path from 'node:path';
import { PUBLIC_SAMPLES } from '../lib/harness.mjs';

async function undoAll(h, max = 400) {
  let n = 0;
  while (n < max && await h.page.evaluate(() => window.__tses().ih.canUndo())) {
    await h.page.keyboard.down('Control'); await h.page.keyboard.press('z'); await h.page.keyboard.up('Control');
    n++;
    if (n % 10 === 0) await h.settle(`되돌리기 ${n}`);
  }
  await h.settle('되돌리기 끝');
  return n;
}
async function redoAll(h, max = 400) {
  let n = 0;
  while (n < max && await h.page.evaluate(() => window.__tses().ih.canRedo())) {
    await h.page.keyboard.down('Control'); await h.page.keyboard.press('y'); await h.page.keyboard.up('Control');
    n++;
    if (n % 10 === 0) await h.settle(`다시 하기 ${n}`);
  }
  await h.settle('다시 하기 끝');
  return n;
}
const pause = () => sleep(350); // 타자 병합(300ms) 경계를 넘겨 단계를 나눈다

/** 섞은 동작 30여 단계 */
async function mixedOps(h) {
  const k = (c) => h.chord(c);
  await h.type('The quick brown fox'); await pause();
  await k('Enter'); await h.type('jumps over'); await pause();
  await h.composeSyllables(['ㅎ', '하', '한'], '한'); await h.composeSyllables(['ㄱ', '그', '글'], '글'); await pause();
  await k('Control+Home'); for (let i = 0; i < 3; i++) await k('Shift+ArrowRight');
  await k('Control+b'); await pause();                                   // 굵게
  await k('Control+i'); await pause();                                   // 기울임
  await k('End'); await k('Enter'); await h.type('third line'); await pause();
  await k('Alt+Shift+c'); await pause();                                 // 가운데
  await k('Control+Home'); await k('Shift+End'); await k('Control+u'); await pause(); // 밑줄
  await k('ArrowDown'); await k('Home'); await k('Delete'); await pause(); // 글자 지우기
  await k('End'); await k('Backspace'); await k('Backspace'); await pause();
  await k('Control+End'); await k('Home'); await k('Backspace'); await pause(); // 문단 합치기
  await h.type(' merged'); await pause();
  await k('Control+Home'); await k('End'); await k('Enter'); await pause(); // 빈 문단
  await k('Tab'); await h.type('tabbed'); await pause();
  await k('Shift+Home'); await k('Control+]'); await pause();            // 크기
  await h.exec('format:strikethrough'); await pause();                   // 취소선(명령)
  await k('Home'); await h.page.select('#linespacing-select', '250'); await pause(); // 줄 간격
  await h.page.evaluate(() => {
    const dt = new DataTransfer(); dt.setData('text/plain', 'pasted\nmulti line');
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }); await pause();
  await k('Control+a'); await k('Alt+Shift+h'); await pause();          // 전체 오른쪽 정렬
  await k('Control+End'); await k('Shift+Enter'); await h.type('soft'); await pause();
  await k('Control+Home'); await k('Shift+ArrowDown'); await k('Shift+ArrowDown'); await k('Delete'); await pause(); // 문단 넘는 지우기
  await h.type('X'); await pause();
  await h.composeSyllables(['ㄷ', '두'], '두'); await h.composeSyllables(['ㄱ', '그', '글'], '글'); await pause();
  await k('Control+Home'); await k('Shift+End'); await k('Control+b'); await pause();
  await k('End'); await k('Enter'); await k('Enter'); await h.type('end'); await pause();
  await h.exec('format:superscript'); await h.type('sup'); await pause();
  await h.settle('섞은 동작');
}

export default [
  T('빈 문서 — 섞은 동작 30단계 전부 되돌리기·다시 하기', async (h) => {
    await h.newDoc();
    const initial = await h.snapshot();
    await mixedOps(h);
    const final = await h.snapshot();
    const nu = await undoAll(h);
    console.log(`    [측정] 되돌리기 ${nu}단계`);
    ok(nu >= 30, `되돌리기 단계가 30 이상이어야: ${nu}`);
    sameSnapshot(await h.snapshot(), initial, '전부 되돌린 뒤 처음과 같아야');
    const nr = await redoAll(h);
    ok(nr === nu, `다시 하기 단계 수 ${nr} = 되돌리기 ${nu}`);
    sameSnapshot(await h.snapshot(), final, '전부 다시 한 뒤 끝과 같아야');
    // 한 번 더 왕복
    await undoAll(h);
    sameSnapshot(await h.snapshot(), initial, '두 번째 전부 되돌리기');
  }),

  T('견본 문서 — 섞은 동작 뒤 전부 되돌리면 원본과 같다', async (h) => {
    await h.open(path.join(PUBLIC_SAMPLES, 'biz_plan.hwp'));
    await h.clickBodyStart();
    const initial = await h.snapshot(80);
    await mixedOps(h);
    const final = await h.snapshot(80);
    const nu = await undoAll(h);
    ok(nu >= 30, `되돌리기 단계: ${nu}`);
    sameSnapshot(await h.snapshot(80), initial, '전부 되돌린 뒤 원본과 같아야');
    await redoAll(h);
    sameSnapshot(await h.snapshot(80), final, '전부 다시 한 뒤 끝과 같아야');
  }),

  T('되돌린 뒤 새 편집은 다시 하기 기록을 지운다', async (h) => {
    await h.newDoc();
    await h.type('abc'); await pause();
    await h.type('def'); await pause();
    await h.press('Control+z');
    ok(await h.page.evaluate(() => window.__tses().ih.canRedo()), '다시 하기 가능');
    await h.type('X');
    ok(!(await h.page.evaluate(() => window.__tses().ih.canRedo())), '새 편집 뒤 다시 하기 없음');
    await h.press('Control+y');
    ok((await h.paraText(0)).endsWith('X'), `다시 하기가 무시돼야: ${await h.paraText(0)}`);
  }),
];
