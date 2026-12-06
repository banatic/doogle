// 다각형 — 여러 점 찍고 두 번 누르기 / Enter / Esc / 시작점 누르기로 끝내기, 점 1~2개로 끝낼 때.
// 꼭짓점은 HWPX 로 내보내 읽은 <hc:pt> 와 누른 자리(쪽 px)를 ±3px 로 견준다.
import {
  T, withChecks, act, newBlank, typeText, pickShape, pageToClient, pageToClientNoScroll, shapes, selected,
  hwpxShapes, drawState, drawModeLeft, sleep, near, fmt, HWP_PER_PX, assertCaretAndTyping,
} from './lib.mjs';

const PTS = [{ x: 160, y: 380 }, { x: 260, y: 240 }, { x: 380, y: 300 }, { x: 330, y: 420 }];

async function clickPts(ed, pts, { lastDouble = false } = {}) {
  for (let i = 0; i < pts.length; i++) {
    const p = i === 0 ? await pageToClient(ed, 0, pts[i].x, pts[i].y) : await pageToClientNoScroll(ed, 0, pts[i].x, pts[i].y);
    if (lastDouble && i === pts.length - 1) await ed.page.mouse.click(p.x, p.y, { count: 2 });
    else await ed.page.mouse.click(p.x, p.y);
    await sleep(120);
  }
  await sleep(300);
}

async function polygonVerts(ed) {
  const nodes = (await hwpxShapes(ed)).filter((n) => n.kind === 'polygon');
  return nodes.map((n) => n.pts.map((p) => ({ x: (n.pos.x + p.x) / HWP_PER_PX, y: (n.pos.y + p.y) / HWP_PER_PX })));
}

function sameVerts(v, want, tol = 3) {
  return v && v.length === want.length && v.every((p, i) => near(p.x, want[i].x, tol) && near(p.y, want[i].y, tol));
}

function finishTest(name, how, { pts = PTS, expect = PTS, closed = false } = {}) {
  return T(`다각형: ${name}`, async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await typeText(ed, 'poly');
    await pickShape(ed, 'polygon');
    await act(ed, `${name} — 점 찍기`, () => clickPts(ed, pts, { lastDouble: how === 'dbl' }), { c });
    if (how === 'Enter' || how === 'Escape') await act(ed, `${name} — ${how}`, async () => { await ed.page.keyboard.press(how); await sleep(400); }, { c });
    if (how === 'start') {
      const p = await pageToClientNoScroll(ed, 0, pts[0].x + 2, pts[0].y + 1);
      await act(ed, `${name} — 시작점 누르기`, async () => { await ed.page.mouse.click(p.x, p.y); await sleep(400); }, { c });
    }
    const list = await shapes(ed);
    const verts = await polygonVerts(ed);
    if (expect === null) {
      c.eq(list.length, 0, `${name}: 다각형이 생기면 안 된다`);
    } else {
      c.eq(list.length, 1, `${name}: 다각형 1개`);
      const want = closed ? [...expect, expect[0]] : expect;
      c.ok(sameVerts(verts[0], want) || (closed && sameVerts(verts[0], expect)),
        `${name}: 꼭짓점이 누른 자리와 같아야 한다 ${fmt(verts[0])} 기대 ${fmt(want)}`);
      c.ok(!!(await selected(ed)), `${name}: 끝낸 뒤 다각형이 골라져 있어야 한다`);
    }
    const st = await drawState(ed);
    c.ok(!drawModeLeft(st), `${name}: 끝낸 뒤 그리기 모드가 남으면 안 된다 ${fmt(st)}`);
    await ed.page.keyboard.press('Escape');
    await sleep(150);
    await assertCaretAndTyping(ed, c, name);
  }));
}

export default [
  finishTest('네 점 뒤 마지막 점을 두 번 눌러 끝내기 — 끝점이 두 번 들어가지 않는다', 'dbl'),
  finishTest('네 점 찍고 Enter 로 끝내기', 'Enter'),
  finishTest('네 점 찍고 Esc 로 끝내기(그린 데까지 확정)', 'Escape'),
  finishTest('네 점 찍고 시작점을 다시 눌러 닫기', 'start', { closed: true }),
  finishTest('점 하나 찍고 Esc — 아무것도 생기지 않고 모드가 끝난다', 'Escape', { pts: PTS.slice(0, 1), expect: null }),
  finishTest('점 하나를 두 번 눌러 끝내기 — 아무것도 생기지 않는다', 'dbl', { pts: PTS.slice(0, 1), expect: null }),
  // 한컴: 다각형은 꼭짓점 셋 이상이어야 면이 된다 — 둘이면 만들지 않는 것이 맞다고 본다(확인 못 함, 보고서 참조).
  finishTest('점 둘 찍고 Esc — 면이 없는 다각형을 만들지 않는다', 'Escape', { pts: PTS.slice(0, 2), expect: null }),
  finishTest('점 둘째를 두 번 눌러 끝내기 — 면이 없는 다각형을 만들지 않는다', 'dbl', { pts: PTS.slice(0, 2), expect: null }),
];
