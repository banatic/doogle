// 그리기 끊기 — 끄는 도중 Esc, 창 밖에서 놓기, 고르기 판/그리기 모드에서 다른 리본 단추 누르기, 도형 바꿔 고르기.
// 끝난 뒤에는 그리기 모드가 남지 않고, 본문을 누르면 캐럿이 가며, 타자가 본문에 들어가야 한다(한컴).
import {
  T, withChecks, act, newBlank, typeText, pickShape, dragClient, dragDrawPage, pageToClient, pageToClientNoScroll, shapes,
  drawState, drawModeLeft, sleep, fmt, box, near, clickRibbon, assertCaretAndTyping, inPage,
} from './lib.mjs';

async function start(ed) {
  await newBlank(ed);
  await typeText(ed, 'intr');
}

export default [
  T('끊기: 사각형을 끄는 도중 Esc → 아무것도 안 생기고 모드가 끝난다', async ({ ed }) => withChecks(async (c) => {
    await start(ed);
    await pickShape(ed, 'rectangle');
    const p = await pageToClient(ed, 0, 200, 250);
    const m = ed.page.mouse;
    await act(ed, '끄는 도중 Esc', async () => {
      await m.move(p.x, p.y); await m.down();
      await m.move(p.x + 60, p.y + 40, { steps: 5 });
      await ed.page.keyboard.press('Escape');
      await m.move(p.x + 120, p.y + 80, { steps: 5 });
      await m.up(); await sleep(400);
    }, { c });
    c.eq((await shapes(ed)).length, 0, 'Esc 로 끊은 그리기는 도형을 만들지 않는다');
    await assertCaretAndTyping(ed, c, '끄는 도중 Esc 뒤');
  })),

  T('끊기: 사각형을 끌다가 창 밖에서 놓기 → 모드가 남지 않는다', async ({ ed }) => withChecks(async (c) => {
    await start(ed);
    await pickShape(ed, 'rectangle');
    const p = await pageToClient(ed, 0, 300, 300);
    const cdp = await ed.page.createCDPSession();
    await act(ed, '창 밖에서 놓기', async () => {
      // puppeteer 의 mouse 는 자기 눌림 상태를 따로 기억해 창 밖 놓기를 모른다 — 처음부터 CDP 로 보낸다
      const ev = (type, x, y, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
      await ev('mouseMoved', p.x, p.y, 0);
      await ev('mousePressed', p.x, p.y, 1);
      for (let i = 1; i <= 5; i++) { await ev('mouseMoved', p.x + 20 * i, p.y + 10 * i, 1); await sleep(15); }
      // 창(뷰포트) 오른쪽 밖으로 나가 거기서 놓는다
      const vw = await ed.page.evaluate(() => window.innerWidth);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: vw + 40, y: p.y + 60, button: 'left', buttons: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: vw + 40, y: p.y + 60, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(400);
    }, { c });
    await cdp.detach().catch(() => {});
    const list = await shapes(ed);
    console.log(`      [관찰] 창 밖 놓기 뒤 도형 ${fmt(list.map(box))}`);
    c.ok(list.length <= 1, `창 밖에서 놓으면 그리기가 끝나야 한다(만들거나 취소): ${list.length}`);
    await ed.page.keyboard.press('Escape');
    await sleep(150);
    await assertCaretAndTyping(ed, c, '창 밖 놓기 뒤');
  })),

  T('끊기: 고르기 판이 열린 채 다른 리본 단추(진하게) → 판이 닫히고 타자가 된다', async ({ ed }) => withChecks(async (c) => {
    await start(ed);
    await clickRibbon(ed, 'insert:shape', 'insert');
    await ed.page.waitForSelector('.shape-picker', { visible: true, timeout: 5000 });
    await act(ed, '다른 단추', () => clickRibbon(ed, 'insert:textbox', 'insert').catch(() => {}), { c });
    // 글상자 단추가 글상자 그리기 모드를 켰다 — Esc 로 끈다(사용자가 하는 대로)
    await ed.page.keyboard.press('Escape');
    await sleep(150);
    c.ok(!(await drawState(ed)).picker, '다른 단추를 누르면 고르기 판이 닫혀야 한다');
    await assertCaretAndTyping(ed, c, '고르기 판 뒤 다른 단추');
  })),

  ...['rectangle', 'polygon', 'connector-straight'].map((kind) => T(`끊기: ${kind} 그리기 모드에서 다른 리본 단추누른 뒤 본문 누르기 → 캐럿`, async ({ ed }) => withChecks(async (c) => {
    await start(ed);
    await pickShape(ed, kind);
    if (kind === 'polygon') {
      const a = await pageToClient(ed, 0, 200, 300);
      await ed.page.mouse.click(a.x, a.y);
      await sleep(150);
    }
    // 다른 리본 명령: [서식] 탭의 '글자 모양' 창 열고 닫기(Esc) — 한컴은 다른 명령을 고르면 그리기가 풀린다
    await act(ed, '다른 리본 명령', async () => {
      await clickRibbon(ed, 'format:char-shape', 'format');
      await sleep(300);
      await ed.page.keyboard.press('Escape');
      await sleep(250);
    }, { c });
    await assertCaretAndTyping(ed, c, `${kind} 모드 뒤 다른 명령`);
  }))),

  T('끊기: 연결선 고른 뒤 다시 도형 판에서 사각형 → 끌면 사각형이 그려진다', async ({ ed }) => withChecks(async (c) => {
    await start(ed);
    await pickShape(ed, 'connector-straight');
    await pickShape(ed, 'rectangle');
    await act(ed, '사각형 끌기', () => dragDrawPage(ed, 0, { x: 200, y: 250 }, { x: 320, y: 330 }), { c });
    const list = await shapes(ed);
    c.eq(list.length, 1, `사각형이 생겨야 한다 — 모드 ${fmt(await drawState(ed))}`);
    if (list[0]) c.ok(near(list[0].x, 200, 3) && near(list[0].w, 120, 3), `끈 자리: ${fmt(box(list[0]))}`);
    const st = await drawState(ed);
    c.ok(!drawModeLeft(st), `연결선 모드가 남으면 안 된다 ${fmt(st)}`);
  })),

  T('끊기: 다각형 고른 뒤 다시 도형 판에서 타원 → 끌면 타원이 그려진다', async ({ ed }) => withChecks(async (c) => {
    await start(ed);
    await pickShape(ed, 'polygon');
    await pickShape(ed, 'ellipse');
    await act(ed, '타원 끌기', () => dragDrawPage(ed, 0, { x: 200, y: 250 }, { x: 320, y: 330 }), { c });
    const list = await shapes(ed);
    c.eq(list.length, 1, `타원 하나만 생겨야 한다 — 모드 ${fmt(await drawState(ed))}, 도형 ${fmt(list.map(box))}`);
    const st = await drawState(ed);
    c.ok(!drawModeLeft(st), `다각형 모드가 남으면 안 된다 ${fmt(st)}`);
  })),

];
