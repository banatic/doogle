// 찾기·바꾸기(바꾸기·모두 바꾸기), 되돌리기.
import { T, eq, ok, sleep } from './lib.mjs';

async function doc(h) {
  await h.newDoc();
  await h.type('apple banana apple');
  await h.press('Enter');
  await h.type('cherry Apple apple');
  await h.press('Enter');
  await h.composeSyllables(['ㅅ', '사'], '사');
  await h.composeSyllables(['ㄱ', '과'], '과');
  await h.page.keyboard.press('Space');
  await h.composeSyllables(['ㅅ', '사'], '사');
  await h.composeSyllables(['ㄱ', '과'], '과');
  await h.settle('문서 준비');
}
async function openReplace(h) {
  await h.press('Control+F2');
  await h.page.waitForSelector('.find-dialog', { visible: true, timeout: 5000 });
  return h.page.$$('.find-dialog .find-dialog-input');
}
async function clickButton(h, text) {
  const btn = await h.page.evaluateHandle((t) => [...document.querySelectorAll('.find-dialog button')].find((b) => b.textContent.trim() === t && b.offsetParent !== null) ?? null, text);
  ok(btn && (await btn.evaluate((b) => !!b)), `"${text}" 단추가 없다`);
  const box = await btn.boundingBox();
  await h.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await h.settle(`단추 ${text}`);
}

export default [
  T('찾기(Ctrl+F) — 다음 찾기, 대소문자 무시, 끝에서 처음으로', async (h) => {
    await doc(h);
    await h.press('Control+Home');
    await h.press('Control+f');
    await h.page.waitForSelector('.find-dialog', { visible: true, timeout: 5000 });
    await h.page.keyboard.type('apple');
    await h.page.keyboard.press('Enter');
    await h.settle('찾기 1');
    eq(await h.selection(), { start: { para: 0, off: 0 }, end: { para: 0, off: 5 } }, '첫 찾기');
    await h.page.keyboard.press('Enter');
    await h.settle('찾기 2');
    eq(await h.selection(), { start: { para: 0, off: 13 }, end: { para: 0, off: 18 } }, '둘째');
    await h.page.keyboard.press('Enter');
    await h.settle('찾기 3');
    eq(await h.selection(), { start: { para: 1, off: 7 }, end: { para: 1, off: 12 } }, '대소문자 무시로 Apple');
    const count = await h.page.$eval('.find-dialog-match-count', (e) => e.textContent);
    ok(/4/.test(count), `찾은 개수 4: ${count}`);
    await h.page.keyboard.press('Enter'); await h.settle('4');
    await h.page.keyboard.press('Enter'); await h.settle('5 (처음으로)');
    eq(await h.selection(), { start: { para: 0, off: 0 }, end: { para: 0, off: 5 } }, '끝에서 처음으로 돈다');
    await h.page.keyboard.press('Escape');
    await h.settle('Esc');
    ok(await h.focused(), '닫은 뒤 편집 초점');
    // 선택을 지우고 타자하면 찾은 낱말이 바뀐다(한컴: 찾은 블록 유지)
    await h.type('X');
    eq(await h.paraText(0), 'X banana apple', '찾은 블록에 타자');
  }),

  T('한글 찾기 — 조합으로 쓴 글을 찾는다', async (h) => {
    await doc(h);
    await h.press('Control+Home');
    await h.press('Control+f');
    await h.page.waitForSelector('.find-dialog', { visible: true, timeout: 5000 });
    await h.page.keyboard.type('사과');
    await h.page.keyboard.press('Enter');
    await h.settle('한글 찾기');
    eq(await h.selection(), { start: { para: 2, off: 0 }, end: { para: 2, off: 2 } }, '한글 찾기');
  }),

  T('바꾸기 한 번·모두 바꾸기와 되돌리기', async (h) => {
    await doc(h);
    const before = await h.texts();
    await h.press('Control+Home');
    const [q, r] = await openReplace(h);
    await q.click(); await h.page.keyboard.type('apple');
    await r.click(); await h.page.keyboard.type('pear');
    await clickButton(h, '바꾸기'); // 첫 번째는 찾기만
    await clickButton(h, '바꾸기'); // 바꾸기
    const t1 = await h.texts();
    eq(t1[0], 'pear banana apple', '한 번 바꾸기');
    await clickButton(h, '모두 바꾸기');
    const t2 = await h.texts();
    eq(t2.slice(0, 2), ['pear banana pear', 'cherry pear pear'], '모두 바꾸기(대소문자 무시)');
    eq(t2[2], before[2], '다른 문단 그대로');
    await h.page.keyboard.press('Escape');
    await h.settle('닫기');
    await h.press('Control+z');
    const t3 = await h.texts();
    eq(t3.slice(0, 2), ['pear banana apple', 'cherry Apple apple'], '모두 바꾸기는 한 번에 되돌린다');
    await h.press('Control+z');
    eq(await h.texts(), before, '바꾸기 되돌리기');
    await h.press('Control+y');
    await h.press('Control+y');
    eq((await h.texts()).slice(0, 2), ['pear banana pear', 'cherry pear pear'], '다시 하기');
  }),

  T('모두 바꾸기 — 바꿀 글이 찾을 글을 품을 때 끝나야 한다(무한 반복 없음)', async (h) => {
    await h.newDoc();
    await h.type('aa aa aa');
    await h.press('Control+Home');
    const [q, r] = await openReplace(h);
    await q.click(); await h.page.keyboard.type('a');
    await r.click(); await h.page.keyboard.type('aaa');
    await clickButton(h, '모두 바꾸기');
    eq(await h.paraText(0), 'aaaaaa aaaaaa aaaaaa', '각 a 를 한 번씩만 바꾼다');
    // 빈 글로 바꾸기(지우기)
    await q.click({ clickCount: 1 }); await h.chord('Control+a'); await h.page.keyboard.type('aaa');
    await r.click(); await h.chord('Control+a'); await h.page.keyboard.press('Backspace');
    await clickButton(h, '모두 바꾸기');
    eq(await h.paraText(0), '  ', '빈 글로 모두 바꾸기');
  }),

  T('여러 쪽 문서 모두 바꾸기(1000곳) — 멈추지 않는다', async (h) => {
    await h.newDoc();
    const big = Array.from({ length: 500 }, (_, i) => `항목 ${i} foo 그리고 foo`).join('\n');
    await h.page.evaluate((d) => {
      const dt = new DataTransfer(); dt.setData('text/plain', d);
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, big);
    await h.settle('준비', 30_000);
    await h.press('Control+Home');
    const [q, r] = await openReplace(h);
    await q.click(); await h.page.keyboard.type('foo');
    await r.click(); await h.page.keyboard.type('바');
    const t0 = Date.now();
    const btn = await h.page.evaluateHandle(() => [...document.querySelectorAll('.find-dialog button')].find((b) => b.textContent.trim() === '모두 바꾸기'));
    await btn.click();
    await h.settle('모두 바꾸기 1000', 30_000);
    console.log(`    [측정] 1000곳 모두 바꾸기 ${Date.now() - t0}ms`);
    const t = await h.texts();
    eq(t[0], '항목 0 바 그리고 바', '첫 문단');
    eq(t[499], '항목 499 바 그리고 바', '끝 문단');
    eq(t.join('').includes('foo'), false, '남은 foo 없음');
    await h.page.keyboard.press('Escape');
    await h.press('Control+z');
    eq((await h.texts())[499], '항목 499 foo 그리고 foo', '한 번에 되돌리기');
  }),
];
