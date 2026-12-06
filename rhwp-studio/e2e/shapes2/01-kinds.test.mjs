// 도형 고르기 판의 11종 각각 — 그리기 → 골라짐 → 끌어 옮기기 → 손잡이 크기 → 화살표 → 속성 창 확인 →
// 되돌리기/다시 하기 사슬 → hwp·hwpx 저장 → 다시 열기 뒤 같은 종류·자리·크기.
//
// 허용 오차: 그리기·끌기·손잡이는 화면 px 기준 ±3px(배율 1 이라 쪽 px 와 같다), 저장 왕복은 ±1.5px(HWPUNIT 반올림).
// 연결선은 한컴처럼 "연결점에서 연결점으로 끌기"로 먼저 그려 보고, 안 되면 결함으로 적은 뒤 두 번 누르기로 이어 간다.
import {
  T, withChecks, act, newBlank, typeText, pickShape, dragDrawPage, dragClient, pageToClient, pageToClientNoScroll,
  shapes, selected, shapeProps, hwpxShapes, nodeNear, handlePoint, nearestDark, clientBox, press, undo, redo,
  contextCommand, openOverlays, closeAllOverlays, editorHasFocus, saveAndReopen, sleep, near, fmt, box, drawState,
  drawModeLeft, LINK_TYPE, HWP_PER_PX, bodyText,
} from './lib.mjs';

const TOL = 3;
const TOL_SAVE = 1.5;

/** 종류별 그리기 정의(쪽 좌표 px). a→b 끌기, 다각형은 꼭짓점, 연결선은 두 사각형 사이. */
const GEOM = {
  line: { a: { x: 160, y: 220 }, b: { x: 380, y: 330 } },
  rectangle: { a: { x: 160, y: 220 }, b: { x: 380, y: 330 } },
  ellipse: { a: { x: 160, y: 220 }, b: { x: 380, y: 330 } },
  arc: { a: { x: 160, y: 220 }, b: { x: 380, y: 330 } },
  polygon: { pts: [{ x: 160, y: 330 }, { x: 270, y: 220 }, { x: 380, y: 330 }] },
  connector: { A: { a: { x: 120, y: 220 }, b: { x: 220, y: 300 } }, B: { a: { x: 400, y: 260 }, b: { x: 500, y: 360 } } },
};

function expectedBox(kind) {
  if (kind === 'polygon') {
    const xs = GEOM.polygon.pts.map((p) => p.x); const ys = GEOM.polygon.pts.map((p) => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }
  if (kind.startsWith('connector-')) {
    // A 오른쪽 가운데(220,260) → B 왼쪽 가운데(400,310)
    return { x: 220, y: 260, w: 180, h: 50 };
  }
  const g = GEOM[kind];
  return { x: Math.min(g.a.x, g.b.x), y: Math.min(g.a.y, g.b.y), w: Math.abs(g.b.x - g.a.x), h: Math.abs(g.b.y - g.a.y) };
}

function sameBox(s, e, tol) {
  return !!s && near(s.x, e.x, tol) && near(s.y, e.y, tol) && near(s.w, e.w, tol) && near(s.h, e.h, tol);
}

const isLineKind = (k) => k === 'line' || k.startsWith('connector-');
const hwpxKind = (k) => (k.startsWith('connector-') ? 'connector' : k);

/** 새로 생긴 도형(이전 목록에 없는 것) */
function fresh(before, after) {
  return after.find((s) => !before.some((b) => b.ppi === s.ppi && b.ci === s.ci && b.sec === s.sec)) ?? null;
}

/** 도형을 누를 자리(화면 좌표) — 채운 도형은 안쪽, 선·호는 화면 캡처에서 찾은 선 위의 점. */
async function grabPoint(ed, kind, s) {
  const cb = await clientBox(ed, s, 6);
  if (kind === 'rectangle' || kind === 'ellipse') return { x: cb.x + cb.w / 2, y: cb.y + cb.h / 2 };
  if (kind === 'polygon') return { x: cb.x + cb.w / 2, y: cb.y + cb.h * 0.7 };
  let tx; let ty;
  if (kind === 'arc') { tx = cb.x + 6 + (s.w * cb.zoom) * (0.5 + 0.5 * Math.SQRT1_2); ty = cb.y + 6 + (s.h * cb.zoom) * (0.5 - 0.5 * Math.SQRT1_2); }
  else { tx = cb.x + 6 + s.w * cb.zoom * 0.3; ty = cb.y + 6 + s.h * cb.zoom * 0.3; }
  const p = await nearestDark(ed, cb, tx, ty);
  return p ?? { x: tx, y: ty };
}

async function drawConnectorAnchors(ed, c) {
  for (const k of ['A', 'B']) {
    await pickShape(ed, 'rectangle');
    await act(ed, `연결 대상 ${k} 그리기`, () => dragDrawPage(ed, 0, GEOM.connector[k].a, GEOM.connector[k].b), { c });
  }
  // 고른 것 풀기(본문 빈 곳)
  const body = await pageToClient(ed, 0, 600, 135);
  await ed.page.mouse.click(body.x, body.y);
  await sleep(150);
}

/** 종류별로 그린다. 그린 뒤 새 도형을 돌려준다(없으면 null). */
async function drawKind(ed, c, kind) {
  const before = await shapes(ed);
  if (kind === 'polygon') {
    await pickShape(ed, 'polygon');
    const pts = GEOM.polygon.pts;
    await act(ed, '다각형 꼭짓점 찍기', async () => {
      for (const p of pts.slice(0, -1)) { const q = await pageToClient(ed, 0, p.x, p.y); await ed.page.mouse.click(q.x, q.y); await sleep(120); }
      const last = await pageToClientNoScroll(ed, 0, pts[pts.length - 1].x, pts[pts.length - 1].y);
      await ed.page.mouse.click(last.x, last.y, { count: 2 });
      await sleep(400);
    }, { c });
  } else if (kind.startsWith('connector-')) {
    await pickShape(ed, kind);
    // 한컴: 연결점(A 오른쪽 가운데)에서 눌러 연결점(B 왼쪽 가운데)까지 끌어 놓는다.
    const p = await pageToClient(ed, 0, 220, 260);
    const q = await pageToClientNoScroll(ed, 0, 400, 310);
    await act(ed, '연결선 끌어 그리기', () => dragClient(ed, p, q), { c });
    let s = fresh(before, await shapes(ed));
    if (!s) {
      c.fails.push(`${kind}: 연결점에서 연결점으로 끌어도 연결선이 생기지 않는다(한컴은 끌기로 그린다) — 그리기 모드 ${fmt(await drawState(ed))}`);
      // 지금 구현의 길(두 번 누르기)로 이어 간다
      // 끌기의 누르기가 시작점을 잡아 둔 채 모드가 남아 있다 — Esc 로 끝내고 새로 고른다
      if ((await drawState(ed)).connector) { await ed.page.keyboard.press('Escape'); await sleep(150); }
      await pickShape(ed, kind);
      await act(ed, '연결선 두 번 누르기', async () => { await ed.page.mouse.click(p.x, p.y); await sleep(150); await ed.page.mouse.click(q.x, q.y); await sleep(400); }, { c });
      s = fresh(before, await shapes(ed));
    }
    return s;
  } else {
    await pickShape(ed, kind);
    await act(ed, `${kind} 끌어 그리기`, () => dragDrawPage(ed, 0, GEOM[kind].a, GEOM[kind].b), { c });
  }
  return fresh(before, await shapes(ed));
}

/** 같은 도형을 다시 찾는다(문단·번호가 그대로라 가정, 없으면 마지막 것). */
async function findAgain(ed, ref) {
  const list = await shapes(ed);
  return list.find((s) => s.ppi === ref.ppi && s.ci === ref.ci) ?? null;
}

function fullChain(kind) {
  return T(`11종 전 과정: ${kind}`, async ({ ed }) => withChecks(async (c) => {
    await newBlank(ed);
    await typeText(ed, `chain ${kind}`);
    if (kind.startsWith('connector-')) await drawConnectorAnchors(ed, c);
    const n0 = (await shapes(ed)).length;
    const text0 = await bodyText(ed);

    // ── 그리기
    const s1 = await drawKind(ed, c, kind);
    if (!s1) { c.fails.push(`${kind}: 그려지지 않았다`); return; }
    const exp = expectedBox(kind);
    c.ok(sameBox(s1, exp, TOL), `${kind}: 그린 자리·크기 ${fmt(box(s1))} 기대 ${fmt(exp)} (±${TOL}px)`);
    c.eq(await bodyText(ed), text0, `${kind}: 그린 뒤 본문 글이 그대로`);
    const st = await drawState(ed);
    c.ok(!drawModeLeft(st), `${kind}: 그린 뒤 그리기 모드가 끝나야 한다 ${fmt(st)}`);
    // 종류(HWPX 로 내보내 본 태그)
    const nodes = await hwpxShapes(ed);
    const node = nodeNear(nodes, s1, 4);
    c.eq(node?.kind ?? null, hwpxKind(kind), `${kind}: 문서에 든 개체 종류`);
    if (kind.startsWith('connector-')) {
      const pr = await shapeProps(ed, s1);
      c.eq(pr.connectorType, LINK_TYPE[kind], `${kind}: 연결선 종류 번호`);
      c.ok(node?.startPt?.subject && node.startPt.subject !== '0' && node?.endPt?.subject && node.endPt.subject !== '0',
        `${kind}: 두 끝이 도형 연결점에 이어져야 한다: start ${fmt(node?.startPt)} end ${fmt(node?.endPt)}`);
    }
    if (kind === 'polygon' && node) {
      const verts = node.pts.map((p) => ({ x: node.pos.x / HWP_PER_PX + p.x / HWP_PER_PX, y: node.pos.y / HWP_PER_PX + p.y / HWP_PER_PX }));
      const want = GEOM.polygon.pts;
      c.ok(verts.length === want.length && verts.every((v, i) => near(v.x, want[i].x, TOL) && near(v.y, want[i].y, TOL)),
        `polygon: 꼭짓점이 누른 자리와 같아야 한다(두 번 누르기 끝점이 두 번 들어가면 안 된다): ${fmt(verts)} 기대 ${fmt(want)}`);
    }
    // 골라짐
    const sel = await selected(ed);
    c.ok(sel && sel.ref && sel.ref.ppi === s1.ppi && sel.ref.ci === s1.ci, `${kind}: 그린 도형이 골라져 있어야 한다: ${fmt(sel)}`);
    const ref = { ppi: s1.ppi, ci: s1.ci };

    // ── 끌어 옮기기 (화면 +60,+40)
    const g = await grabPoint(ed, kind, s1);
    await act(ed, `${kind} 끌어 옮기기`, () => dragClient(ed, g, { x: g.x + 60, y: g.y + 40 }, { steps: 10 }), { c });
    const s2 = await findAgain(ed, ref);
    const exp2 = s1 && { x: s1.x + 60, y: s1.y + 40, w: s1.w, h: s1.h };
    // 양 끝이 도형에 붙은 연결선을 통째로 끌거나 화살표로 옮길 때의 한컴 동작(떨어짐/붙은 채 안 움직임)은 확인하지
    // 못했다 — 연결선은 관찰만 적고 판정하지 않는다.
    if (kind.startsWith('connector-')) console.log(`      [관찰] ${kind} 통째 끌기: ${fmt(box(s1))} → ${fmt(box(s2))}`);
    else c.ok(sameBox(s2, exp2, TOL), `${kind}: 끈 만큼 옮겨져야 한다 ${fmt(box(s2))} 기대 ${fmt(exp2)}`);
    c.ok(!!(await selected(ed)), `${kind}: 옮긴 뒤에도 골라져 있어야 한다`);

    // ── 손잡이로 크기 (+40,+30)
    if (!(await selected(ed)) && s2) await ed.page.mouse.click((await grabPoint(ed, kind, s2)).x, (await grabPoint(ed, kind, s2)).y);
    const dir = isLineKind(kind) ? 'ne' : 'se';
    const h = await handlePoint(ed, dir);
    c.ok(!!h, `${kind}: '${dir}' 손잡이가 있어야 한다`);
    let s3 = s2;
    if (h) {
      // 연결선 끝은 B 안쪽에 놓으면 다시 B 에 붙을 수 있어, B 밖 빈 곳(왼쪽 아래)으로 끈다
      const conn = kind.startsWith('connector-');
      const d = conn ? { x: -40, y: 100 } : { x: 40, y: 30 };
      await act(ed, `${kind} 손잡이 끌기`, () => dragClient(ed, h, { x: h.x + d.x, y: h.y + d.y }, { steps: 8 }), { c });
      s3 = await findAgain(ed, ref);
      const exp3 = s2 && (conn ? { x: s2.x, y: s2.y, w: s2.w - 40, h: s2.h + 100 } : { x: s2.x, y: s2.y, w: s2.w + 40, h: s2.h + 30 });
      c.ok(sameBox(s3, exp3, TOL), `${kind}: 손잡이 끈 만큼 커져야 한다 ${fmt(box(s3))} 기대 ${fmt(exp3)}`);
    }

    // ── 화살표 (→×3, ↓×2)
    if (!(await selected(ed)) && s3) { const gp = await grabPoint(ed, kind, s3); await ed.page.mouse.click(gp.x, gp.y); await sleep(150); }
    await act(ed, `${kind} 화살표`, async () => { for (let i = 0; i < 3; i++) await press(ed, 'ArrowRight'); for (let i = 0; i < 2; i++) await press(ed, 'ArrowDown'); }, { c });
    const s4 = await findAgain(ed, ref);
    if (kind.startsWith('connector-')) console.log(`      [관찰] ${kind} 화살표: ${fmt(box(s3))} → ${fmt(box(s4))}`);
    else c.ok(s4 && s3 && s4.x > s3.x + 0.5 && s4.y > s3.y + 0.5 && near(s4.w, s3.w, 0.5) && near(s4.h, s3.h, 0.5),
      `${kind}: 화살표로 오른쪽·아래로 옮겨지고 크기는 그대로: ${fmt(box(s3))} → ${fmt(box(s4))}`);
    c.eq(await bodyText(ed), text0, `${kind}: 화살표가 본문 글을 건드리면 안 된다`);

    // ── 속성 창 → 확인(바꾸지 않음)
    if (s4) {
      const gp = await grabPoint(ed, kind, s4);
      const r = await act(ed, `${kind} 속성 창 열기`, () => contextCommand(ed, gp, 'insert:picture-props'), { c });
      c.ok(r?.ok, `${kind}: 오른쪽 단추 차림표에 '개체 속성'이 있어야 한다: ${r?.items ?? ''}`);
      if (r?.ok) {
        const dlg = await ed.page.waitForSelector('.pp-dialog', { visible: true, timeout: 5000 }).catch(() => null);
        c.ok(!!dlg, `${kind}: 속성 창이 떠야 한다`);
        if (dlg) await act(ed, `${kind} 속성 창 확인`, async () => { await ed.page.click('.pp-dialog .dialog-btn-primary'); await sleep(400); }, { c });
      }
      c.eq((await openOverlays(ed)).length, 0, `${kind}: 확인 뒤 창이 닫혀야 한다`);
      await closeAllOverlays(ed);
      const s5 = await findAgain(ed, ref);
      c.ok(sameBox(s5, s4, 0.6), `${kind}: 바꾸지 않고 확인하면 자리·크기 그대로 ${fmt(box(s4))} → ${fmt(box(s5))}`);
      c.ok(await editorHasFocus(ed), `${kind}: 속성 창 뒤 초점이 편집기에`);
      if (kind.startsWith('connector-')) {
        const pr = await shapeProps(ed, s5 ?? s4);
        c.eq(pr.connectorType, LINK_TYPE[kind], `${kind}: 속성 창 확인 뒤에도 연결선 종류 그대로`);
      }
    }
    const sFinal = await findAgain(ed, ref);

    // ── 되돌리기 사슬: 화살표 → 손잡이 → 끌기 → 그리기
    // 실제로 바뀐 상태만 사슬에 넣는다(바뀌지 않은 단계는 기록도 없어야 한다)
    const raw = [['그린 뒤', s1], ['끌기 뒤', s2], ['손잡이 뒤', s3], ['화살표 뒤', s4]];
    const states = raw.filter(([, s], i) => s && (i === 0 || !sameBox(s, raw[i - 1][1], 0.6)));
    const chain = states.slice(0, -1).reverse();
    for (const [label, want] of chain) {
      let ok = false;
      for (let i = 0; i < 8; i++) {
        await act(ed, `${kind} Ctrl+Z`, () => undo(ed), { c });
        const cur = await findAgain(ed, ref);
        if (sameBox(cur, want, 0.6)) { ok = true; break; }
        if (!cur || (await shapes(ed)).length <= n0) break;
      }
      c.ok(ok, `${kind}: 되돌리기로 '${label}' 상태 ${fmt(box(want))} 에 닿아야 한다 (지금 ${fmt(box(await findAgain(ed, ref)))})`);
    }
    let extra = 0;
    while ((await shapes(ed)).length > n0 && extra < 8) { await act(ed, `${kind} Ctrl+Z (그리기)`, () => undo(ed), { c }); extra++; }
    c.ok(extra <= 1, `${kind}: 마지막 상태에서 그리기까지 Ctrl+Z 가 ${extra}번 더 필요했다 — 아무것도 바꾸지 않은 동작이 되돌리기 기록에 남았다`);
    c.eq((await shapes(ed)).length, n0, `${kind}: 그리기까지 되돌리면 도형이 없어진다`);
    c.eq(await bodyText(ed), text0, `${kind}: 되돌린 뒤 본문 글이 그대로`);
    // 다시 하기 사슬
    const seen = [];
    for (let i = 0; i < 14; i++) {
      await act(ed, `${kind} Ctrl+Y`, () => redo(ed), { c });
      const cur = await findAgain(ed, ref);
      if (cur) seen.push(box(cur));
      if (sameBox(cur, sFinal, 0.6)) break;
    }
    c.ok(sameBox(await findAgain(ed, ref), sFinal, 0.6), `${kind}: 다시 하기로 마지막 상태 ${fmt(box(sFinal))} 로 돌아와야 한다 (거친 상태 ${fmt(seen)})`);
    c.ok(seen.length && sameBox(seen[0], s1, 0.6), `${kind}: 첫 다시 하기는 '그린 뒤' 상태여야 한다: ${fmt(seen[0])}`);

    // ── 저장 → 다시 열기
    const final = await findAgain(ed, ref);
    const finalNodes = await hwpxShapes(ed);
    const finalNode = final ? nodeNear(finalNodes, final, 4) : null;
    const nAll = (await shapes(ed)).length;
    for (const fmtName of ['hwp', 'hwpx']) {
      await act(ed, `${kind} ${fmtName} 저장·다시 열기`, () => saveAndReopen(ed, `kind-${kind}-${Date.now()}`, fmtName), { c });
      const list = await shapes(ed);
      c.eq(list.length, nAll, `${kind} ${fmtName}: 다시 연 뒤 도형 수`);
      const again = final ? list.find((s) => sameBox(s, final, TOL_SAVE)) : null;
      c.ok(!!again, `${kind} ${fmtName}: 다시 연 뒤 같은 자리·크기 ${fmt(box(final))} (±${TOL_SAVE}px) — 있는 것 ${fmt(list.map(box))}`);
      const nn = again ? nodeNear(await hwpxShapes(ed), again, 4) : null;
      c.eq(nn?.kind ?? null, hwpxKind(kind), `${kind} ${fmtName}: 다시 연 뒤 종류`);
      if (kind === 'polygon' && finalNode && nn) c.eq(nn.pts, finalNode.pts, `polygon ${fmtName}: 다시 연 뒤 꼭짓점`);
      if (kind.startsWith('connector-') && again) {
        const pr = await shapeProps(ed, again);
        c.eq(pr.connectorType, LINK_TYPE[kind], `${kind} ${fmtName}: 다시 연 뒤 연결선 종류`);
        c.ok(nn?.startPt?.subject === finalNode?.startPt?.subject && nn?.endPt?.subject === finalNode?.endPt?.subject,
          `${kind} ${fmtName}: 다시 연 뒤 연결 대상 그대로: ${fmt([nn?.startPt, nn?.endPt])} 기대 ${fmt([finalNode?.startPt, finalNode?.endPt])}`);
      }
    }
  }), { timeoutMs: 300_000 });
}

export default [
  'line', 'rectangle', 'ellipse', 'polygon', 'arc',
  'connector-straight', 'connector-straight-arrow', 'connector-stroke', 'connector-stroke-arrow', 'connector-arc', 'connector-arc-arrow',
].map(fullChain);
