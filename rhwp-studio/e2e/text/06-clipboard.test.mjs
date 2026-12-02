// 복사·잘라내기·붙여 넣기: 문서 안(서식 유지), 바깥 일반 글, 바깥 HTML, 특수 문자 넣기.
import { T, eq, ok, sleep } from './lib.mjs';

/** 바깥 프로그램에서 복사한 것을 붙여 넣는 것처럼 paste 이벤트를 낸다(운영체제 클립보드 대신). */
async function pasteExternal(h, data) {
  await h.page.evaluate((d) => {
    const ta = document.activeElement;
    const dt = new DataTransfer();
    for (const [k, v] of Object.entries(d)) dt.setData(k, v);
    ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, data);
  await h.settle('붙여 넣기');
}
/** Ctrl+C/X 를 누르고 그때 브라우저가 클립보드에 쓴 것을 가로채 돌려준다 */
async function copyKey(h, combo) {
  await h.page.evaluate(() => {
    window.__clip = null;
    // 버블 단계(편집기 처리 뒤)에서 바로 읽는다 — 이벤트가 끝나면 clipboardData 는 읽을 수 없다
    const grab = (e) => { window.__clip = { t: e.clipboardData.getData('text/plain'), h: e.clipboardData.getData('text/html') }; };
    document.addEventListener('copy', grab, { once: true });
    document.addEventListener('cut', grab, { once: true });
  });
  await h.press(combo);
  await sleep(100);
  return h.page.evaluate(() => window.__clip);
}

export default [
  T('문서 안 복사·붙여 넣기 — 글과 굵게 유지', async (h) => {
    await h.newDoc();
    await h.type('copy me now');
    await h.press('Home');
    for (let i = 0; i < 4; i++) await h.chord('Shift+ArrowRight');
    await h.press('Control+b');
    const clip = await copyKey(h, 'Control+c');
    ok(clip && clip.t === 'copy', `복사한 글: ${JSON.stringify(clip?.t)}`);
    await h.press('End');
    // 브라우저 Ctrl+V 는 운영체제 클립보드를 읽는다 — 방금 복사한 데이터를 그대로 붙여 넣는다
    await pasteExternal(h, { 'text/plain': clip.t, 'text/html': clip.h });
    eq(await h.paraText(0), 'copy me nowcopy', '붙여 넣은 글');
    eq((await h.charAt(0, 11)).bold, true, '붙여 넣은 글 굵게 유지');
    eq((await h.cursor()).off, 15, '붙여 넣은 뒤 커서는 끝');
    await h.press('Control+z');
    eq(await h.paraText(0), 'copy me now', '되돌리기');
  }),

  T('잘라내기 — 문단 넘는 선택, 붙여 넣으면 문단 구조 복원', async (h) => {
    await h.newDoc();
    await h.type('one');
    await h.press('Enter');
    await h.type('two');
    await h.press('Enter');
    await h.type('three');
    await h.press('Control+Home');
    await h.press('ArrowRight');
    await h.press('Shift+ArrowDown');
    const s = await h.selection();
    eq([s.start.para, s.start.off, s.end.para], [0, 1, 1], '선택');
    const cutText = `ne\n${'two'.slice(0, s.end.off)}`;
    const left = `o${'two'.slice(s.end.off)}`;
    const clip = await copyKey(h, 'Control+x');
    ok(clip && clip.t.replace(/\r\n/g, '\n') === cutText, `잘라낸 글: ${JSON.stringify(clip?.t)} (기대 ${JSON.stringify(cutText)})`);
    eq(await h.texts(), [left, 'three'], '잘라낸 뒤');
    await pasteExternal(h, { 'text/plain': clip.t, 'text/html': clip.h });
    eq(await h.texts(), ['one', 'two', 'three'], '제자리 붙여 넣기로 복원');
    await h.press('Control+z');
    eq(await h.texts(), [left, 'three'], '붙여 넣기 되돌리기');
    await h.press('Control+z');
    eq(await h.texts(), ['one', 'two', 'three'], '잘라내기 되돌리기');
  }),

  T('바깥 일반 글 붙여 넣기 — 여러 줄은 문단으로', async (h) => {
    await h.newDoc();
    await h.type('[]');
    await h.press('ArrowLeft');
    await pasteExternal(h, { 'text/plain': 'line A\r\nline B\nline C' });
    eq(await h.texts(), ['[line A', 'line B', 'line C]'], '여러 줄 붙여 넣기');
    eq(await h.cursor(), { sec: 0, para: 2, off: 6, cell: false }, '커서는 붙여 넣은 끝');
    await h.press('Control+z');
    eq(await h.texts(), ['[]'], '한 번에 되돌리기');
  }),

  T('바깥 HTML 붙여 넣기 — 굵게·기울임 반영, 스크립트 무시', async (h) => {
    await h.newDoc();
    await pasteExternal(h, {
      'text/plain': 'Bold and italic',
      'text/html': '<html><body><!--StartFragment--><p><b>Bold</b> and <i>italic</i><script>window.__pwned=1</script><img src=x onerror="window.__pwned=2"></p><!--EndFragment--></body></html>',
    });
    const t = (await h.texts()).join('|');
    ok(t.includes('Bold and italic'), `HTML 붙여 넣은 글: ${t}`);
    const p = (await h.texts()).findIndex((x) => x.includes('Bold'));
    const off = (await h.paraText(p)).indexOf('Bold');
    eq((await h.charAt(p, off)).bold, true, 'HTML <b> → 굵게');
    const io = (await h.paraText(p)).indexOf('italic');
    eq((await h.charAt(p, io)).italic, true, 'HTML <i> → 기울임');
    await sleep(300);
    eq(await h.page.evaluate(() => window.__pwned ?? null), null, '붙여 넣은 HTML 의 스크립트가 돌면 안 된다');
  }),

  T('선택 위에 붙여 넣기 — 바꾸고 한 번에 되돌리기', async (h) => {
    await h.newDoc();
    await h.type('replace THIS word');
    await h.press('Home');
    for (let i = 0; i < 8; i++) await h.chord('ArrowRight');
    for (let i = 0; i < 4; i++) await h.chord('Shift+ArrowRight');
    await pasteExternal(h, { 'text/plain': 'that' });
    eq(await h.paraText(0), 'replace that word', '바꾸기');
    await h.press('Control+z');
    eq(await h.paraText(0), 'replace THIS word', '한 번에 되돌리기');
  }),

  T('큰 글 붙여 넣기(2000줄) — 멈추지 않고 쪽이 늘어난다', async (h) => {
    await h.newDoc();
    const big = Array.from({ length: 2000 }, (_, i) => `줄 ${i} 가나다라마바사 abcdefg`).join('\n');
    const t0 = Date.now();
    await h.page.evaluate((d) => {
      const dt = new DataTransfer(); dt.setData('text/plain', d);
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, big);
    const ms = await h.settle('큰 붙여 넣기', 30_000);
    const took = Date.now() - t0;
    console.log(`    [측정] 2000줄 붙여 넣기 ${took}ms (멈춤 확인 ${ms}ms)`);
    eq((await h.texts()).length, 2000, '문단 수');
    ok((await h.pageCount()) > 20, `쪽 수: ${await h.pageCount()}`);
    await h.type('끝');
    eq((await h.paraText(1999)).endsWith('abcdefg끝'), true, '붙여 넣은 뒤 끝에서 타자');
    await h.press('Control+z');
    await h.press('Control+z');
    const after = await h.texts();
    ok(after.length === 1 && after[0] === '', `되돌리기로 빈 문서: ${after.length}`);
  }),

  T('문자표(특수 문자) 넣기', async (h) => {
    await h.newDoc();
    await h.type('a');
    await h.press('Alt+F10');
    await h.page.waitForSelector('.sym-dialog .sym-cell', { visible: true, timeout: 5000 });
    // 첫 기호 칸을 두 번 눌러 넣는다(한컴: 두 번 누르기 = 넣기)
    const cell = await h.page.evaluateHandle(() => [...document.querySelectorAll('.sym-dialog .sym-char-grid .sym-cell')]
      .find((e) => /^[^\sA-Za-z0-9]$/.test(e.textContent.trim()) && e.offsetParent !== null) ?? null);
    ok(cell, '문자표 칸을 찾지 못했다');
    const sym = await cell.evaluate((e) => e.textContent.trim());
    const b = await cell.boundingBox();
    await h.multiClick(b.x + b.width / 2, b.y + b.height / 2, 2);
    let t = await h.paraText(0);
    if (t === 'a') {
      // 두 번 누르기로 안 들어가면 "넣기" 단추
      await h.page.evaluate(() => {
        const wrap = [...document.querySelectorAll('.dialog-wrap')].find((e) => e.offsetParent !== null);
        [...wrap.querySelectorAll('button')].find((x) => /넣기|확인/.test(x.textContent))?.click();
      });
      await h.settle('넣기');
      t = await h.paraText(0);
    }
    eq(t, `a${sym}`, '특수 문자 들어감');
    await h.page.keyboard.press('Escape');
    await h.settle('닫기');
    ok(await h.focused(), '닫은 뒤 편집 초점');
    await h.type('b');
    ok((await h.paraText(0)).endsWith('b'), '이어서 타자');
  }),
];
