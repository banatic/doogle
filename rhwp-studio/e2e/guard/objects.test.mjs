// 교차 결함 — 글상자·도형 누르기, 개체 속성 상한, 수식 되돌리기.
import { clickRibbon, listControls, pageToClient } from '../layout/lib.mjs';
import { bodyText, Checks, inPage, newDoc, realErrors, sleep, T, typeText, waitFor } from './lib.mjs';

const SHAPE_TYPES = ['shape', 'line', 'group'];
async function shapes(ed) { return (await listControls(ed)).filter((c) => SHAPE_TYPES.includes(c.type) && !c.headerFooter); }
async function selected(ed) {
  return inPage(ed, (ih) => (ih.cursor.isInPictureObjectSelection() ? JSON.parse(JSON.stringify(ih.cursor.getSelectedPictureRef?.() ?? null)) : null));
}
async function dragDraw(ed, a, b) {
  const p = await pageToClient(ed, 0, a.x, a.y);
  const q = await pageToClient(ed, 0, b.x, b.y);
  const m = ed.page.mouse;
  await m.move(p.x, p.y); await m.down();
  await m.move((p.x + q.x) / 2, (p.y + q.y) / 2, { steps: 4 });
  await m.move(q.x, q.y, { steps: 4 }); await m.up();
  await sleep(400);
  await ed.alive('도형 그리기');
}
async function drawTextbox(ed, a, b) { await clickRibbon(ed, 'insert:textbox', 'insert'); await sleep(150); await dragDraw(ed, a, b); }
async function drawRect(ed, a, b) {
  await clickRibbon(ed, 'insert:shape', 'insert');
  await ed.page.waitForSelector('.shape-picker', { visible: true, timeout: 5000 });
  const btn = await ed.page.evaluate(() => { const el = document.querySelectorAll('.shape-picker .shape-picker-btn')[1]; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await ed.page.mouse.click(btn.x, btn.y);
  await sleep(150);
  await dragDraw(ed, a, b);
}
async function clickAt(ed, s, rel, opts = {}) {
  const p = await pageToClient(ed, s.page, s.x + s.w * rel.x, s.y + s.h * rel.y);
  await ed.page.mouse.click(p.x, p.y, opts);
  await sleep(250);
  return p;
}
async function dialogTitle(ed) {
  return ed.page.evaluate(() => {
    const d = [...document.querySelectorAll('.modal-overlay, .dialog-wrap, [role="dialog"]')].find((x) => x.getClientRects().length > 0);
    return d ? (d.querySelector('.dialog-title')?.textContent ?? d.getAttribute('aria-label') ?? d.textContent ?? '').trim().slice(0, 40) : null;
  });
}

export default [
  T('글상자: 골라 둔 글상자 안을 한 번 누르면 글 편집으로 들어가고, 친 글자는 글상자에 들어간다', async ({ ed }) => {
    const c = new Checks();
    await newDoc(ed);
    await typeText(ed, 'body');
    await drawTextbox(ed, { x: 150, y: 220 }, { x: 420, y: 320 });
    await typeText(ed, 'IN');
    const tb = (await shapes(ed))[0];
    c.ok(tb, '글상자 있음');
    // 본문을 눌러 빠져나온 뒤, 글상자 테두리를 눌러 고른다
    await clickAt(ed, { page: 0, x: 100, y: 110, w: 0, h: 0 }, { x: 0, y: 0 });
    await clickAt(ed, tb, { x: 0, y: 0.5 });
    const sel = await selected(ed);
    console.log(`      [관찰] 테두리 누른 뒤 선택=${JSON.stringify(sel)}`);
    c.ok(sel?.type === 'shape', '테두리를 누르면 글상자가 골라진다');
    // 골라 둔 글상자 안쪽을 한 번 누른다(움직이지 않음)
    await clickAt(ed, tb, { x: 0.6, y: 0.5 });
    const pos = await inPage(ed, (ih) => JSON.parse(JSON.stringify(ih.getCursorPosition())));
    const sel2 = await selected(ed);
    console.log(`      [관찰] 안쪽 누른 뒤 선택=${JSON.stringify(sel2)}, 캐럿=${JSON.stringify(pos)}`);
    c.ok(!sel2, '안쪽을 누르면 개체 선택이 풀리고 글 편집으로 들어가야 한다');
    c.ok(pos.isTextBox === true || (pos.cellPath?.length ?? 0) > 0, `캐럿이 글상자 안에 있어야 한다: ${JSON.stringify(pos)}`);
    await typeText(ed, 'Q');
    const body = await bodyText(ed);
    c.ok(!body.includes('Q'), `친 글자가 본문에 들어가면 안 된다: ${JSON.stringify(body)}`);
    c.ok(await inPage(ed, (ih, wasm) => wasm.searchAllText('Q', true, true).length > 0), '친 글자는 글상자 안에 있어야 한다');
    // 골라 둔 글상자 안을 끌면 여전히 옮겨진다(끌기는 그대로)
    await clickAt(ed, { page: 0, x: 100, y: 110, w: 0, h: 0 }, { x: 0, y: 0 });
    await clickAt(ed, tb, { x: 0, y: 0.5 });
    const p = await pageToClient(ed, 0, tb.x + tb.w * 0.6, tb.y + tb.h * 0.5);
    await ed.page.mouse.move(p.x, p.y); await ed.page.mouse.down();
    await ed.page.mouse.move(p.x + 40, p.y + 30, { steps: 6 }); await ed.page.mouse.up();
    await sleep(400);
    const tb2 = (await shapes(ed))[0];
    c.ok(Math.abs(tb2.x - tb.x - 40) < 8, `골라 둔 글상자 안쪽 끌기는 옮기기: x ${tb.x.toFixed(1)} → ${tb2.x.toFixed(1)}`);
    c.eq(realErrors(ed.takeConsoleErrors()), [], '콘솔 오류');
    c.done();
  }),

  T('도형: 사각형을 두 번 누르면 개체 속성 창이 열린다(선택이 풀리지 않는다)', async ({ ed }) => {
    const c = new Checks();
    await newDoc(ed);
    await typeText(ed, 'body');
    await drawRect(ed, { x: 150, y: 220 }, { x: 350, y: 320 });
    await clickAt(ed, { page: 0, x: 100, y: 110, w: 0, h: 0 }, { x: 0, y: 0 });
    const r = (await shapes(ed))[0];
    const p = await pageToClient(ed, 0, r.x + r.w / 2, r.y + r.h / 2);
    await ed.page.mouse.click(p.x, p.y, { count: 1 });
    await ed.page.mouse.click(p.x, p.y, { count: 2 });
    await sleep(600);
    const title = await dialogTitle(ed);
    console.log(`      [관찰] 두 번 누른 뒤 창=${JSON.stringify(title)}, 선택=${JSON.stringify(await selected(ed))}`);
    c.ok(title && /개체 속성|도형|속성/.test(title), `개체 속성 창이 열려야 한다: ${JSON.stringify(title)}`);
    c.eq(realErrors(ed.takeConsoleErrors()), [], '콘솔 오류');
    await ed.page.keyboard.press('Escape');
    await sleep(200);
    c.done();
  }),

  T('수식: 넣고 확인한 뒤 되돌리기 한 번에 수식이 사라지고, 다시 하기로 같은 수식이 돌아온다', async ({ ed }) => {
    const c = new Checks();
    await newDoc(ed);
    await typeText(ed, 'eq ');
    const eqCount = () => listControls(ed).then((l) => l.filter((x) => x.type === 'equation').length);
    const depth0 = await inPage(ed, (ih) => ih.history?.undoStack?.length ?? -1);
    await clickRibbon(ed, 'insert:equation', 'insert');
    await ed.page.waitForSelector('.modal-overlay textarea, .dialog-wrap textarea', { visible: true, timeout: 5000 });
    await sleep(200);
    await ed.page.keyboard.type('a over b', { delay: 5 });
    await sleep(300);
    // 확인 단추
    const ok = await ed.page.evaluate(() => {
      const b = [...document.querySelectorAll('.modal-overlay button, .dialog-wrap button')].find((x) => /^(확인|넣기)$/.test(x.textContent.trim()) && x.getClientRects().length > 0);
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    c.ok(ok, '확인 단추');
    if (ok) await ed.page.mouse.click(ok.x, ok.y);
    await sleep(500);
    c.eq(await eqCount(), 1, '수식 1개');
    const script = await inPage(ed, (ih, wasm) => {
      for (let p = 0; p < wasm.pageCount; p++) for (const x of wasm.getPageControlLayout(p).controls) if (x.type === 'equation') return wasm.getEquationProperties(x.secIdx, x.paraIdx, x.controlIdx).script;
      return null;
    });
    c.eq(script, 'a over b', '수식 내용');
    const depth1 = await inPage(ed, (ih) => ih.history?.undoStack?.length ?? -1);
    console.log(`      [관찰] 되돌리기 기록 ${depth0} → ${depth1}`);
    c.eq(depth1 - depth0, 1, '수식 넣기는 되돌리기 기록 하나');
    await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('z'); await ed.page.keyboard.up('Control');
    await sleep(400);
    c.eq(await eqCount(), 0, '되돌리기 한 번에 수식이 사라진다');
    c.eq(await bodyText(ed), 'eq ', '본문은 수식 넣기 전과 같다');
    await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('y'); await ed.page.keyboard.up('Control');
    await sleep(400);
    c.eq(await eqCount(), 1, '다시 하기로 수식이 돌아온다');
    c.eq(realErrors(ed.takeConsoleErrors()), [], '콘솔 오류');
    c.done();
  }),
];

