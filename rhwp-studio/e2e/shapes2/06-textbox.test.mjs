// 글상자 — 그린 뒤 바로 타자(영문 + 한글 조합), 테두리를 눌러 골라 끌기·손잡이 크기, 글상자 안에 그림 넣기.
import path from 'node:path';
import {
  T, withChecks, act, newBlank, typeText, clickRibbon, dragDrawPage, dragClient, pageToClient, shapes, selected,
  hwpxShapes, handlePoint, sleep, near, fmt, box, bodyText, imeType, undo, listControls, solidPng, OUT_DIR, inPage,
  waitFor, drawState, drawModeLeft,
} from './lib.mjs';

const TB = { a: { x: 160, y: 240 }, b: { x: 420, y: 360 } };

async function drawTextbox(ed, c) {
  await clickRibbon(ed, 'insert:textbox', 'insert');
  await act(ed, '글상자 그리기', () => dragDrawPage(ed, 0, TB.a, TB.b), { c });
  return (await shapes(ed))[0] ?? null;
}

async function tbNode(ed) { return (await hwpxShapes(ed)).find((n) => n.kind === 'textbox') ?? null; }

export default [
  T('글상자: 그리고 바로 영문·한글(IME) 타자 → 테두리로 골라 끌기·손잡이 크기 → 글 그대로 → 되돌리기', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await typeText(ed, 'body');
    const s = await drawTextbox(ed, c);
    if (!s) { c.fails.push('글상자가 생기지 않았다'); return; }
    c.ok(near(s.x, 160, 3) && near(s.y, 240, 3) && near(s.w, 260, 3) && near(s.h, 120, 3), `끈 자리·크기 ${fmt(box(s))}`);
    const st = await drawState(ed);
    c.ok(!drawModeLeft(st), `그린 뒤 모드가 끝나야 한다 ${fmt(st)}`);
    await act(ed, '영문 타자', () => typeText(ed, 'AB'), { c });
    await act(ed, '한글 조합', () => imeType(ed, [[['ㅎ', '하', '한'], '한'], [['ㄱ', '그', '글'], '글']]), { c });
    const n1 = await tbNode(ed);
    c.eq(n1?.text ?? null, 'AB한글', '글상자 안 글');
    c.eq(await bodyText(ed), 'body', '본문 글은 그대로');
    // 다른 곳 누르고 테두리(왼쪽 변 가운데)를 눌러 고른다
    const out = await pageToClient(ed, 0, 600, 135);
    await ed.page.mouse.click(out.x, out.y); await sleep(150);
    const edge = await pageToClient(ed, 0, s.x, s.y + s.h / 2);
    await act(ed, '테두리 누르기', async () => { await ed.page.mouse.click(edge.x, edge.y); await sleep(200); }, { c });
    c.eq((await selected(ed))?.ref?.type, 'shape', '테두리를 누르면 글상자가 개체로 골라진다');
    // 변 가운데는 크기 손잡이라, 테두리의 다른 곳(왼쪽 변 위쪽 30%)을 잡고 끈다
    const grab = await pageToClient(ed, 0, s.x + 1, s.y + s.h * 0.3);
    await act(ed, '테두리 끌기', () => dragClient(ed, grab, { x: grab.x + 50, y: grab.y + 30 }, { steps: 10 }), { c });
    const s2 = (await shapes(ed))[0];
    c.ok(s2 && near(s2.x, s.x + 50, 3) && near(s2.y, s.y + 30, 3) && near(s2.w, s.w, 1), `끈 만큼 옮겨짐 ${fmt(box(s2))}`);
    const h = await handlePoint(ed, 'se');
    c.ok(!!h, 'se 손잡이');
    if (h) await act(ed, '손잡이 끌기', () => dragClient(ed, h, { x: h.x + 40, y: h.y + 20 }), { c });
    const s3 = (await shapes(ed))[0];
    c.ok(s3 && s2 && near(s3.w, s2.w + 40, 3) && near(s3.h, s2.h + 20, 3), `손잡이로 커짐 ${fmt(box(s2))} → ${fmt(box(s3))}`);
    c.eq((await tbNode(ed))?.text ?? null, 'AB한글', '옮기고 키운 뒤에도 글상자 안 글 그대로');
    for (let i = 0; i < 2; i++) await act(ed, 'Ctrl+Z', () => undo(ed), { c });
    const s4 = (await shapes(ed))[0];
    c.ok(s4 && near(s4.x, s.x, 1) && near(s4.w, s.w, 1), `두 번 되돌리면 처음 자리·크기 ${fmt(box(s4))}`);
    c.eq((await tbNode(ed))?.text ?? null, 'AB한글', '되돌린 뒤에도 글 그대로');
  })),

  T('글상자: 안에 캐럿을 두고 그림 넣기 → 그림이 글상자 안에 들어가고 글상자와 함께 옮겨진다', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await typeText(ed, 'body');
    const s = await drawTextbox(ed, c);
    if (!s) { c.fails.push('글상자가 생기지 않았다'); return; }
    await typeText(ed, 'x');
    const file = await solidPng(path.join(OUT_DIR, 'red-60x40.png'), 60, 40);
    await openRibbonImage(ed, file);
    const at = await pageToClient(ed, 0, s.x + 40, s.y + 30);
    const hit = await inPage(ed, (ih, wasm, a) => JSON.parse(JSON.stringify(wasm.hitTest(0, a.x, a.y))), { x: s.x + 40, y: s.y + 30 });
    console.log('      [관찰] 글상자 안 hitTest', JSON.stringify(hit));
    await act(ed, '글상자 안 누르기(그림 놓기)', async () => { await ed.page.mouse.click(at.x, at.y); await sleep(600); }, { c });
    const pics = (await listControls(ed)).filter((x) => x.type === 'image');
    c.eq(pics.length, 1, '그림 1개');
    const pic = pics[0];
    c.ok(pic && pic.x >= s.x - 1 && pic.y >= s.y - 1 && pic.x + pic.w <= s.x + s.w + 1 && pic.y + pic.h <= s.y + s.h + 1, `그림이 글상자 안에: 그림 ${fmt(box(pic))} 글상자 ${fmt(box(s))}`);
    c.ok((await tbNode(ed))?.hasPicInText, '문서 구조상 그림이 글상자 글(drawText) 안에 있어야 한다');
    // 글상자를 옮기면 그림도 따라간다
    const out = await pageToClient(ed, 0, 600, 135);
    await ed.page.mouse.click(out.x, out.y); await sleep(150);
    const edge = await pageToClient(ed, 0, s.x + 1, s.y + s.h - 10);
    await ed.page.mouse.click(edge.x, edge.y); await sleep(200);
    await act(ed, '글상자 끌기', () => dragClient(ed, edge, { x: edge.x + 60, y: edge.y + 40 }, { steps: 10 }), { c });
    const sMoved = (await shapes(ed))[0];
    c.ok(sMoved && near(sMoved.x - s.x, 60, 3) && near(sMoved.y - s.y, 40, 3), `글상자가 (60,40) 옮겨져야 한다: ${fmt(box(s))} → ${fmt(box(sMoved))}`);
    const pic2 = (await listControls(ed)).find((x) => x.type === 'image');
    c.ok(pic && pic2 && near(pic2.x - pic.x, 60, 3) && near(pic2.y - pic.y, 40, 3), `그림이 글상자와 함께 (60,40) 옮겨져야 한다: ${fmt(box(pic))} → ${fmt(box(pic2))}`);
  })),
];

async function openRibbonImage(ed, file) {
  const { openRibbonTab } = await import('./lib.mjs');
  await openRibbonTab(ed, 'insert');
  const [chooser] = await Promise.all([
    ed.page.waitForFileChooser({ timeout: 10_000 }),
    ed.page.click('#dg-rpanel-insert [data-cmd="insert:image"]'),
  ]);
  await chooser.accept([file]);
  await waitFor(() => inPage(ed, (ih) => !!ih.imagePlacementMode), 15_000, '그림 배치 모드');
}
