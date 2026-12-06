// 경계 — 끌지 않고 한 번 누르기·1px 끌기, 단 폭보다 넓게 끌기, 쪽 밖까지 끌기, 3쪽에서(스크롤한 채) 그리기,
// 확대 200%·50% 에서 그리기(화면 픽셀로 누른 자리와 견준다), 표 칸 위에서 그리기, 머리말 편집 중 그리기.
import {
  T, withChecks, act, newBlank, typeText, pickShape, dragClient, dragDrawPage, pageToClient, pageToClientNoScroll,
  shapes, allShapesIncludingHF, sleep, near, fmt, box, captureClip, diffDarkBox, hideSelectionLayer, shot, manyLines, assertCaretAndTyping, clickRibbon,
  insertTableGrid, listControls, bodyText, inPage, selected, drawState, drawModeLeft, press, typeText as type2,
} from './lib.mjs';


/**
 * 쪽 좌표 a→b 를 마우스로 끌어 그리고, 화면에서 새로 어두워진 픽셀 상자를 마우스로 끈 사각형과 견준다(선 굵기 포함 ±3px).
 * 앱의 좌표 공식은 마우스 자리를 고르는 데만 쓰고, 판정은 "누른 화면 좌표 ↔ 그려진 화면 픽셀"로 한다.
 */
async function drawAndPixel(ed, c, pageIdx, a, b, label) {
  await pickShape(ed, 'rectangle');
  // 도형을 고르면 리본이 바뀌어 편집 영역 크기가 바뀌고(스크롤 보정) — 그것이 자리 잡은 뒤 마우스 자리를 잰다
  await sleep(400);
  const p = await pageToClient(ed, pageIdx, a.x, a.y);
  const q = await pageToClientNoScroll(ed, pageIdx, b.x, b.y);
  const x1 = Math.min(p.x, q.x); const y1 = Math.min(p.y, q.y); const x2 = Math.max(p.x, q.x); const y2 = Math.max(p.y, q.y);
  const before = await captureClip(ed, { x: x1 - 25, y: y1 - 25, w: x2 - x1 + 50, h: y2 - y1 + 50 });
  await act(ed, label, () => dragClient(ed, p, q), { c });
  await hideSelectionLayer(ed, true);
  const d = await diffDarkBox(ed, before);
  if (!d) await shot(ed, `nodiff-${label}`);
  await hideSelectionLayer(ed, false);
  c.ok(d && near(d.x, x1, 3) && near(d.y, y1, 3) && near(d.x2, x2, 3) && near(d.y2, y2, 3),
    `${label}: 화면에 새로 그려진 선의 상자 ${fmt(d)} 가 마우스로 끈 사각형 ${fmt({ x: x1, y: y1, x2, y2 })} 와 같아야 한다(±3px)`);
  return { p, q };
}

export default [
  T('경계: 사각형 모드에서 끌지 않고 한 번 누르기 → 멈추지 않고, 모드가 끝나고, 타자가 된다', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed); await typeText(ed, 'one');
    await pickShape(ed, 'rectangle');
    const p = await pageToClient(ed, 0, 300, 400);
    await act(ed, '한 번 누르기', async () => { await ed.page.mouse.click(p.x, p.y); await sleep(400); }, { c });
    const list = await shapes(ed);
    console.log(`      [관찰] 한 번 누르기 결과 도형 ${fmt(list.map(box))} (누른 쪽 좌표 300,400)`);
    c.ok(list.length <= 1, '많아야 도형 하나');
    if (list[0]) c.ok(list[0].w >= 5 && list[0].h >= 5, `만든다면 보이는 크기여야 한다: ${fmt(box(list[0]))}`);
    await ed.page.keyboard.press('Escape'); await sleep(150);
    await assertCaretAndTyping(ed, c, '한 번 누르기 뒤');
  })),

  T('경계: 1px 끌기·5px 끌기 → 멈추지 않고 모드가 끝난다', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed); await typeText(ed, 'tiny');
    for (const d of [1, 5]) {
      await pickShape(ed, 'ellipse');
      const p = await pageToClient(ed, 0, 200 + d * 40, 400);
      await act(ed, `${d}px 끌기`, () => dragClient(ed, p, { x: p.x + d, y: p.y + d }, { steps: 2 }), { c });
      const st = await drawState(ed);
      c.ok(!drawModeLeft(st), `${d}px 끌기 뒤 모드가 끝나야 한다 ${fmt(st)}`);
      await ed.page.keyboard.press('Escape'); await sleep(150);
    }
    console.log(`      [관찰] 작은 끌기 결과 ${fmt((await shapes(ed)).map(box))}`);
    await assertCaretAndTyping(ed, c, '작은 끌기 뒤');
  })),

  T('경계: 단 폭보다 넓게 끌어 그리기 → 끈 자리·크기 그대로(줄여서 가운데로 옮기지 않는다)', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed); await typeText(ed, 'wide');
    await drawAndPixel(ed, c, 0, { x: 40, y: 300 }, { x: 760, y: 400 }, '넓게 끌기');
    const s = (await shapes(ed))[0];
    c.ok(s && near(s.x, 40, 3) && near(s.y, 300, 3) && near(s.w, 720, 3) && near(s.h, 100, 3), `끈 사각형 (40,300) 720×100 이어야 한다: ${fmt(box(s))}`);
  })),

  T('경계: 쪽 오른쪽·아래 밖까지 끌기 → 누른 자리에서 시작, 멈추지 않음', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed); await typeText(ed, 'edge');
    await pickShape(ed, 'rectangle');
    const p = await pageToClient(ed, 0, 650, 1000);
    const q = await pageToClientNoScroll(ed, 0, 880, 1180); // 쪽(794×1123) 밖 회색 바탕
    await act(ed, '쪽 밖까지 끌기', () => dragClient(ed, p, q), { c });
    const s = (await shapes(ed))[0];
    c.ok(!!s, '도형이 생겨야 한다');
    c.ok(s && s.page === 0 && near(s.x, 650, 3) && near(s.y, 1000, 3), `누른 자리(1쪽 650,1000)에서 시작해야 한다: ${fmt(s)}`);
    console.log(`      [관찰] 쪽 밖 끌기 결과 ${fmt(s)}`);
    await assertCaretAndTyping(ed, c, '쪽 밖 끌기 뒤');
  })),

  T('경계: 캐럿은 1쪽, 3쪽으로 스크롤해 그리기 → 3쪽 끈 자리에 그려진다(픽셀)', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await manyLines(ed, 110);
    const pages = await inPage(ed, (ih, wasm) => wasm.pageCount);
    c.ok(pages >= 3, `3쪽 이상이어야 한다: ${pages}`);
    const top = await pageToClient(ed, 0, 300, 135);
    await ed.page.mouse.click(top.x, top.y); await sleep(150);
    await drawAndPixel(ed, c, 2, { x: 200, y: 400 }, { x: 380, y: 520 }, '3쪽에서 그리기');
    const s = (await shapes(ed))[0];
    c.ok(s && s.page === 2 && near(s.x, 200, 3) && near(s.y, 400, 3) && near(s.w, 180, 3), `3쪽 (200,400) 180×120 이어야 한다: ${fmt(s)}`);
  }), { timeoutMs: 300_000 }),

  ...[['view:zoom-200', 2], ['view:zoom-50', 0.5]].map(([cmd, z]) => T(`경계: 확대 ${z * 100}% 에서 그리기 → 화면 픽셀이 끈 자리와 같다`, async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed); await typeText(ed, 'zoom');
    await ed.page.evaluate((id) => window.rhwpStudio.automation.execute(id), cmd);
    await sleep(800);
    const zoom = await inPage(ed, (ih) => ih.viewportManager.getZoom());
    c.ok(near(zoom, z, 0.01), `배율 ${zoom}`);
    const { p, q } = await drawAndPixel(ed, c, 0, { x: 200, y: 300 }, { x: 300, y: 360 }, `확대 ${z * 100}% 그리기`);
    const s = (await shapes(ed))[0];
    c.ok(s && near(s.x, 200, 2) && near(s.y, 300, 2) && near(s.w, 100, 2) && near(s.h, 60, 2), `쪽 좌표로 (200,300) 100×60: ${fmt(s)}`);
    // 그 배율에서 끌어 옮기기
    const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    await ed.page.mouse.click(mid.x, mid.y); await sleep(200);
    await act(ed, '옮기기', () => dragClient(ed, mid, { x: mid.x + 40, y: mid.y + 30 }, { steps: 10 }), { c });
    const s2 = (await shapes(ed))[0];
    c.ok(s && s2 && near((s2.x - s.x) * z, 40, 3) && near((s2.y - s.y) * z, 30, 3), `화면에서 (40,30) 끈 만큼 옮겨져야 한다: ${fmt(box(s))} → ${fmt(box(s2))}`);
  }))),

  T('경계: 표 칸 위에서 사각형 끌어 그리기 → 끈 자리에, 표 글은 그대로', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed); await typeText(ed, 'tbl');
    await press(ed, 'Enter');
    await insertTableGrid(ed, 3, 2);
    const tbl = (await listControls(ed, ['table']))[0];
    const p0 = await pageToClient(ed, 0, tbl.x + 20, tbl.y + 8);
    await ed.page.mouse.click(p0.x, p0.y);
    await type2(ed, 'cell');
    const text0 = await bodyText(ed);
    const a = { x: tbl.x + 30, y: tbl.y + 5 }; const b = { x: tbl.x + 150, y: tbl.y + 40 };
    await drawAndPixel(ed, c, 0, a, b, '칸 위 그리기');
    const list = (await listControls(ed)).filter((x) => x.type === 'shape');
    c.eq(list.length, 1, `도형 1개: ${fmt(list)}`);
    if (list[0]) c.ok(near(list[0].x, a.x, 3) && near(list[0].y, a.y, 3) && near(list[0].w, 120, 3), `끈 자리 ${fmt(box(list[0]))} 기대 ${fmt(a)} 120×35`);
    c.eq(await bodyText(ed), text0, '본문·표 글 그대로');
  })),

  T('경계: 머리말 편집 중 사각형 그리기 → 한컴처럼 머리말에 들어간다', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed); await typeText(ed, 'body');
    await clickRibbon(ed, 'page:header-create', 'page');
    await sleep(300);
    await typeText(ed, 'H');
    const before = await bodyText(ed);
    await act(ed, '도형 단추', async () => {
      await clickRibbon(ed, 'insert:shape', 'insert');
      const picker = await ed.page.waitForSelector('.shape-picker', { visible: true, timeout: 1500 }).catch(() => null);
      if (picker) {
        const btn = await ed.page.evaluate(() => { const el = document.querySelectorAll('.shape-picker .shape-picker-btn')[1]; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
        await ed.page.mouse.click(btn.x, btn.y);
        await sleep(150);
        await dragDrawPage(ed, 0, { x: 300, y: 60 }, { x: 380, y: 100 });
      }
    }, { c });
    const all = await allShapesIncludingHF(ed);
    c.eq((await shapes(ed)).length, 0, '본문에는 들어가면 안 된다');
    c.ok(all.some((x) => x.headerFooter), `머리말에 도형이 들어가야 한다(한컴): ${fmt(all)}`);
    c.eq(await bodyText(ed), before, '본문 글 그대로');
    const st = await drawState(ed);
    c.ok(!drawModeLeft(st), `모드가 남으면 안 된다 ${fmt(st)}`);
  })),

  T('머리말 도형: 끈 자리·크기 → 되돌리기/다시 하기 → 골라 화살표로 옮기기·되돌리기 → 지우기·되돌리기 → hwp·hwpx 왕복', async ({ ed }) => withChecks(async (c) => {
    const { redo, undo, saveAndReopen, pickShape: pick } = await import('./lib.mjs');
    await newBlank(ed); await typeText(ed, 'body');
    await clickRibbon(ed, 'page:header-create', 'page');
    await sleep(300);
    await typeText(ed, 'H');
    const hfShapes = async () => (await allShapesIncludingHF(ed)).filter((x) => x.headerFooter);
    await pick(ed, 'rectangle');
    await act(ed, '머리말에 사각형 그리기', () => dragDrawPage(ed, 0, { x: 300, y: 50 }, { x: 380, y: 90 }), { c });
    let hs = await hfShapes();
    c.eq(hs.length, 1, `머리말 도형 1개: ${fmt(hs)}`);
    const s0 = hs[0];
    c.ok(s0 && near(s0.x, 300, 3) && near(s0.y, 50, 3) && near(s0.w, 80, 3) && near(s0.h, 40, 3), `끈 자리·크기 (300,50) 80×40: ${fmt(box(s0))}`);
    c.eq((await shapes(ed)).length, 0, '본문에는 없다');

    await act(ed, 'Ctrl+Z', () => undo(ed), { c });
    c.eq((await hfShapes()).length, 0, '되돌리면 머리말 도형이 없어진다');
    await act(ed, 'Ctrl+Y', () => redo(ed), { c });
    c.eq((await hfShapes()).length, 1, '다시 하기로 돌아온다');

    // 머리말 편집 중 도형을 눌러 골라 화살표로 옮긴다
    const p = await pageToClient(ed, 0, 340, 50.5);
    await act(ed, '머리말 도형 누르기', async () => { await ed.page.mouse.click(p.x, p.y); await sleep(250); }, { c });
    const sel = await selected(ed);
    c.ok(sel?.ref?.headerFooter, `머리말 도형이 골라져야 한다: ${fmt(sel)}`);
    if (sel?.ref?.headerFooter) {
      await act(ed, '→ ×3', async () => { for (let i = 0; i < 3; i++) await press(ed, 'ArrowRight'); }, { c });
      hs = await hfShapes();
      c.ok(hs[0] && hs[0].x > s0.x + 0.5 && near(hs[0].y, s0.y, 0.6), `화살표로 오른쪽으로 옮겨진다: ${fmt(box(hs[0]))}`);
      c.eq((await shapes(ed)).length, 0, '옮겨도 본문 개체는 생기지 않는다');
      await act(ed, 'Ctrl+Z', () => undo(ed), { c });
      hs = await hfShapes();
      c.ok(hs[0] && near(hs[0].x, s0.x, 0.6), `되돌리면 제자리: ${fmt(box(hs[0]))}`);
      const p2 = await pageToClient(ed, 0, 340, 50.5);
      await ed.page.mouse.click(p2.x, p2.y); await sleep(250);
      await act(ed, 'Delete', () => press(ed, 'Delete'), { c });
      c.eq((await hfShapes()).length, 0, 'Delete 로 머리말 도형이 지워진다');
      c.eq(await bodyText(ed), 'body', '본문 글 그대로');
      await act(ed, 'Ctrl+Z', () => undo(ed), { c });
      c.eq((await hfShapes()).length, 1, '지우기를 되돌리면 돌아온다');
    }
    await ed.page.keyboard.press('Escape'); await sleep(150);
    await ed.page.keyboard.press('Escape'); await sleep(150);
    for (const f of ['hwp', 'hwpx']) {
      await act(ed, `${f} 저장·다시 열기`, () => saveAndReopen(ed, `hf-shape-${Date.now()}`, f), { c });
      hs = await hfShapes();
      c.ok(hs.length === 1 && near(hs[0].x, 300, 3) && near(hs[0].y, 50, 3) && near(hs[0].w, 80, 3), `${f} 다시 열어도 머리말 도형 그대로: ${fmt(hs.map(box))}`);
      c.eq((await shapes(ed)).length, 0, `${f} 다시 열어도 본문에는 없다`);
    }
  })),
  T('경계: 화면 밖 개체를 F11 로 고르면 화면이 그 개체로 간다(개체 선택 중 캐럿 스크롤을 끈 뒤)', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await manyLines(ed, 120);
    await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('Home'); await ed.page.keyboard.up('Control'); await sleep(300);
    await pickShape(ed, 'rectangle');
    await act(ed, 'draw', () => dragDrawPage(ed, 0, { x: 200, y: 300 }, { x: 300, y: 360 }), { c });
    await ed.page.keyboard.press('Escape'); await sleep(200);
    await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('End'); await ed.page.keyboard.up('Control'); await sleep(600);
    const st0 = await inPage(ed, () => document.getElementById('scroll-container').scrollTop);
    await ed.page.keyboard.press('F11'); await sleep(600);
    const st1 = await inPage(ed, () => document.getElementById('scroll-container').scrollTop);
    const sel = await selected(ed);
    console.log('      scroll', st0, '->', st1, 'sel', fmt(sel));
    c.ok(sel?.ref?.type === 'shape', 'F11 로 도형이 골라진다');
    c.ok(st1 < st0 - 500, `화면이 도형 쪽으로 가야 한다: ${st0} → ${st1}`);
  }), { timeoutMs: 300_000 }),
];
