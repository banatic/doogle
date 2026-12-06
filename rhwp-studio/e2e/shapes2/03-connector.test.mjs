// 연결선 — 두 도형의 연결점 사이에 잇기 → 한쪽 도형을 옮기면 연결선 끝이 따라온다. 빈 곳에 연결선 그리기.
// 연결선 끝 자리는 HWPX(<hc:startPt>/<hc:endPt>, 도형 기준 로컬 좌표 + 자리)와 배치 상자로 본다.
import {
  T, withChecks, act, newBlank, typeText, pickShape, dragDrawPage, dragClient, pageToClient, pageToClientNoScroll,
  shapes, hwpxShapes, nodeNear, sleep, near, fmt, box, drawState, drawModeLeft, HWP_PER_PX, undo, assertCaretAndTyping,
} from './lib.mjs';

const A = { a: { x: 120, y: 220 }, b: { x: 220, y: 300 } }; // 오른쪽 가운데 (220,260)
const B = { a: { x: 400, y: 260 }, b: { x: 500, y: 360 } }; // 왼쪽 가운데 (400,310)

async function twoRects(ed, c) {
  for (const r of [A, B]) {
    await pickShape(ed, 'rectangle');
    await act(ed, '사각형', () => dragDrawPage(ed, 0, r.a, r.b), { c });
  }
  const body = await pageToClient(ed, 0, 600, 135);
  await ed.page.mouse.click(body.x, body.y);
  await sleep(150);
}

/** 연결선 끝점(쪽 px) — HWPX 마디에서. 뒤집기 깃발 없이 로컬 좌표 + 자리. */
function endpoints(n) {
  if (!n?.startPt || !n?.endPt || !n.pos) return null;
  const sx = n.curSz && n.orgSz && n.orgSz.w ? n.curSz.w / n.orgSz.w : 1;
  const sy = n.curSz && n.orgSz && n.orgSz.h ? n.curSz.h / n.orgSz.h : 1;
  return {
    s: { x: (n.pos.x + n.startPt.x * sx) / HWP_PER_PX, y: (n.pos.y + n.startPt.y * sy) / HWP_PER_PX },
    e: { x: (n.pos.x + n.endPt.x * sx) / HWP_PER_PX, y: (n.pos.y + n.endPt.y * sy) / HWP_PER_PX },
  };
}

async function connectorNode(ed) {
  return (await hwpxShapes(ed)).find((n) => n.kind === 'connector') ?? null;
}

/** 지금 구현이 받는 길(시작 연결점 누르기 → 끝 연결점 누르기)로 잇는다. */
async function connectByClicks(ed, c, kind = 'connector-straight') {
  await pickShape(ed, kind);
  const p = await pageToClient(ed, 0, 220, 260);
  const q = await pageToClientNoScroll(ed, 0, 400, 310);
  await act(ed, '연결선 두 번 누르기', async () => { await ed.page.mouse.click(p.x, p.y); await sleep(150); await ed.page.mouse.click(q.x, q.y); await sleep(400); }, { c });
}

export default [
  T('연결선: 연결점에서 연결점으로 끌어 잇기(한컴 방식)', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await typeText(ed, 'conn');
    await twoRects(ed, c);
    await pickShape(ed, 'connector-straight');
    const p = await pageToClient(ed, 0, 220, 260);
    const q = await pageToClientNoScroll(ed, 0, 400, 310);
    await act(ed, '연결선 끌기', () => dragClient(ed, p, q), { c });
    const n = await connectorNode(ed);
    c.ok(!!n, `끌어서 놓으면 연결선이 생겨야 한다 — 그리기 모드 ${fmt(await drawState(ed))}`);
    const st = await drawState(ed);
    c.ok(!drawModeLeft(st), `끌기 뒤 연결선 모드가 남으면 안 된다 ${fmt(st)}`);
    if ((await drawState(ed)).connector) { await ed.page.keyboard.press('Escape'); await sleep(150); }
    await assertCaretAndTyping(ed, c, '연결선 끌기 뒤');
  })),

  T('연결선: 이은 뒤 끝 도형을 옮기면 연결선 끝이 따라온다 → 되돌리기', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await typeText(ed, 'conn');
    await twoRects(ed, c);
    await connectByClicks(ed, c);
    const n0 = await connectorNode(ed);
    if (!n0) { c.fails.push('두 번 누르기로도 연결선이 생기지 않았다'); return; }
    const e0 = endpoints(n0);
    c.ok(e0 && near(e0.s.x, 220, 3) && near(e0.s.y, 260, 3) && near(e0.e.x, 400, 3) && near(e0.e.y, 310, 3), `처음 끝점 ${fmt(e0)} 기대 (220,260)→(400,310)`);
    // B 를 오른쪽 아래로 (+80,+60) 끈다
    const body = await pageToClient(ed, 0, 600, 135);
    await ed.page.mouse.click(body.x, body.y);
    const from = await pageToClient(ed, 0, 450, 340);
    await act(ed, 'B 끌기', async () => { await ed.page.mouse.click(from.x, from.y); await sleep(150); await dragClient(ed, from, { x: from.x + 80, y: from.y + 60 }, { steps: 10 }); }, { c });
    const bNow = (await shapes(ed)).find((s) => s.type === 'shape' && near(s.x, 480, 4) && near(s.y, 320, 4));
    c.ok(!!bNow, `B 가 (480,320) 으로 옮겨져야 한다: ${fmt((await shapes(ed)).map(box))}`);
    const n1 = await connectorNode(ed);
    const e1 = endpoints(n1);
    c.ok(e1 && near(e1.s.x, 220, 3) && near(e1.s.y, 260, 3), `시작 끝(A 쪽)은 그대로: ${fmt(e1?.s)}`);
    c.ok(e1 && near(e1.e.x, 480, 3) && near(e1.e.y, 370, 3), `끝(B 왼쪽 가운데)이 B 를 따라 (480,370) 으로 와야 한다: ${fmt(e1?.e)}`);
    const conn = (await shapes(ed)).find((s) => s.type === 'line');
    c.ok(conn && near(conn.x + conn.w, 480, 3) && near(conn.y + conn.h, 370, 3), `연결선 배치 상자도 따라와야 한다: ${fmt(box(conn))}`);
    await act(ed, 'Ctrl+Z', () => undo(ed), { c });
    const e2 = endpoints(await connectorNode(ed));
    c.ok(e2 && near(e2.e.x, 400, 3) && near(e2.e.y, 310, 3), `되돌리면 연결선 끝도 처음 자리(400,310): ${fmt(e2?.e)}`);
  })),

  T('연결선: 빈 곳에서 빈 곳으로 끌어 그리기(어디에도 붙지 않은 연결선)', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await typeText(ed, 'free');
    await pickShape(ed, 'connector-stroke-arrow');
    const p = await pageToClient(ed, 0, 200, 300);
    const q = await pageToClientNoScroll(ed, 0, 400, 420);
    await act(ed, '빈 곳 연결선 끌기', () => dragClient(ed, p, q), { c });
    const list = await shapes(ed);
    c.eq(list.length, 1, `빈 곳에 끌어도 연결선이 생겨야 한다(한컴) — 그리기 모드 ${fmt(await drawState(ed))}`);
    if (list[0]) c.ok(near(list[0].x, 200, 3) && near(list[0].y, 300, 3) && near(list[0].w, 200, 3) && near(list[0].h, 120, 3), `끈 자리·크기: ${fmt(box(list[0]))}`);
    if ((await drawState(ed)).connector) { await ed.page.keyboard.press('Escape'); await sleep(150); }
    await assertCaretAndTyping(ed, c, '빈 곳 연결선 뒤');
  })),

  T('연결선: 빈 곳을 한 번 누른 뒤 타자 — 연결선 모드에 갇혀 글자가 안 들어가면 안 된다', async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await typeText(ed, 'stuck');
    await pickShape(ed, 'connector-straight');
    const p = await pageToClient(ed, 0, 300, 400);
    await act(ed, '빈 곳 누르기', async () => { await ed.page.mouse.click(p.x, p.y); await sleep(200); }, { c });
    const before = await (await import('./lib.mjs')).bodyText(ed);
    await act(ed, '바로 타자', () => typeText(ed, 'K'), { c });
    const after = await (await import('./lib.mjs')).bodyText(ed);
    const st = await drawState(ed);
    c.ok(after !== before || !st.connector,
      `연결선 모드에서 빈 곳을 누른 뒤 친 글자가 아무 데도 안 들어가고 모드도 그대로다(멈춘 것처럼 보임): ${fmt(st)}`);
  })),
];
