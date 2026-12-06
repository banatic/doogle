// 환경 조건 행렬의 동작들 — 각 동작은 문서를 원래대로(되돌리기로) 돌려 놓고 끝난다.
// 판정은 화면 픽셀(자홍색 견본 그림의 경계 상자, 앞뒤 캡처 차이)로 한다. 앱 좌표 공식은 쓰지 않는다.
import {
  Checks, PIC_H, PIC_W, TOL, applyZoom, assertEditorAt, capture, currentZoom, diffBox, drag, fmtBox, handleCenters,
  healthy, inPage, listObjects, magentaBox, pageAtClient, pickImage, press, pickShape, pointIn, rectOf, saveShot,
  selectedRef, settle, sleep, undo, visiblePageRegion, waitFor,
} from './lib.mjs';

/** 화면 띠 전체(쪽 밖 포함) — 개체가 엉뚱한 자리에 그려졌는지 찾을 때 쓴다. */
function bandOf(vis) { return { left: vis.band.left, top: vis.band.top, right: vis.band.right, bottom: vis.band.bottom }; }

async function scrollPos(ed) {
  return ed.page.evaluate(() => { const c = document.getElementById('scroll-container'); return { top: c.scrollTop, left: c.scrollLeft }; });
}

/**
 * 동작 하나를 하는 동안 화면이 저절로 스크롤되면(보던 자리를 벗어나면) 결함으로 적고,
 * 픽셀 판정은 계속할 수 있게 원래 스크롤로 되돌려 놓는다.
 */
async function guardScroll(ed, c, label, fn) {
  const before = await scrollPos(ed);
  const r = await fn();
  await settle(ed, 300);
  const after = await scrollPos(ed);
  if (c && (Math.abs(after.top - before.top) > 2 || Math.abs(after.left - before.left) > 2)) {
    c.ok(false, `${label}: 화면이 저절로 스크롤됐다(위 ${Math.round(before.top)} → ${Math.round(after.top)}px) — 보던 자리를 벗어남`);
    await ed.page.evaluate((p) => { const el = document.getElementById('scroll-container'); el.scrollTop = p.top; el.scrollLeft = p.left; el.dispatchEvent(new Event('scroll')); }, before);
    await settle(ed, 500);
  }
  return r;
}

async function imageCount(ed) { return (await listObjects(ed, ['image'])).length; }
async function shapeCount(ed) { return (await listObjects(ed, ['shape', 'line', 'group'])).length; }

/** 새로 생긴 개체(엔진) — 보고용. */
async function newest(ed, types, before) {
  const all = await listObjects(ed, types);
  return all.find((o) => !before.some((b) => b.sec === o.sec && b.ppi === o.ppi && b.ci === o.ci)) ?? all[all.length - 1];
}

/** 리본으로 그림을 골라 화면 점 P 를 한 번 눌러 넣는다. 새 그림(엔진)을 돌려준다. */
async function insertPictureAt(ed, fx, P, c = null) {
  const before = await listObjects(ed, ['image']);
  await pickImage(ed, fx.png);
  await guardScroll(ed, c, '그림 넣기(누르기)', async () => {
    await ed.page.mouse.click(P.x, P.y);
    await waitFor(async () => (await imageCount(ed)) > before.length, 15_000, '그림이 문서에 생김');
    await settle(ed, 400);
  });
  if (c) c.ok((await selectedRef(ed))?.type === 'image', '넣은 그림이 골라진 상태여야 한다(한컴: 넣자마자 개체 선택)');
  return newest(ed, ['image'], before);
}

/** 그림 원본 크기가 화면에 다 들어가도록 누를 자리를 고른다. */
async function pictureSpot(ed, relX = 0.3, relY = 0.22) {
  const vis = await visiblePageRegion(ed);
  const zoom = await currentZoom(ed);
  const P = pointIn(vis.region, relX, relY);
  const room = vis.region.bottom - P.y;
  if (room < PIC_H * zoom + 60) P.y = Math.round(Math.max(vis.region.top + 10, vis.region.bottom - PIC_H * zoom - 60));
  await assertEditorAt(ed, P, '누를 자리');
  return { vis, zoom, P };
}

/** 그림 상자를 화면에서 찾는다 — 없으면 엔진 자리까지 적어 던진다. */
async function mustFindPicture(ed, vis, what, shotName) {
  const png = await capture(ed, { clean: true });
  const box = magentaBox(png, bandOf(vis));
  if (!box) {
    await saveShot(png, shotName);
    const objs = await listObjects(ed, ['image']);
    throw new Error(`${what}: 화면에 그림 픽셀이 없다 — 엔진 그림 ${JSON.stringify(objs.map((o) => ({ page: o.page, x: Math.round(o.x), y: Math.round(o.y), w: Math.round(o.w), h: Math.round(o.h) })))}`);
  }
  return { box, png };
}

/** 문서에 그림이 하나도 화면에 없음을 확인(되돌리기 뒤). */
async function expectNoPicture(ed, vis, c, msg) {
  const png = await capture(ed, { clean: true });
  const box = magentaBox(png, bandOf(vis));
  c.ok(!box, `${msg}: 그림 픽셀이 남아 있다 ${fmtBox(box)}`);
}

// ─── 1. 리본으로 넣고 한 번 누르기 ─────────────────────────

export async function insertClick({ ed, fx, tag }) {
  const c = new Checks();
  const { vis, zoom, P } = await pictureSpot(ed);
  const n0 = await imageCount(ed);
  const pic = await insertPictureAt(ed, fx, P, c);
  await healthy(ed, '그림 넣기(누르기)');
  const { box, png } = await mustFindPicture(ed, vis, '누른 자리 넣기', `${tag}-insertClick`);
  c.near(box.left, P.x, TOL, `그림 왼쪽 = 누른 x (${fmtBox(box)}, 누른 점 ${P.x},${P.y}, 확대 ${Math.round(zoom * 100)}%)`);
  c.near(box.top, P.y, TOL, '그림 위쪽 = 누른 y');
  c.near(box.width, PIC_W * zoom, TOL, '그림 너비 = 원본 × 확대');
  c.near(box.height, PIC_H * zoom, TOL, '그림 높이 = 원본 × 확대');
  if (ed.cond.scroll === 'page3') {
    const want = await pageAtClient(ed, P);
    c.ok(pic.page === want, `보이는 쪽(${want + 1}쪽)에 들어가야 한다 — 엔진은 ${pic.page + 1}쪽`);
  }
  if (c.fails.length) await saveShot(png, `${tag}-insertClick`);
  await undo(ed);
  await healthy(ed, '되돌리기(그림 넣기)');
  c.ok((await imageCount(ed)) === n0, `되돌리기로 그림이 없어져야 한다(${await imageCount(ed)}개 남음)`);
  await expectNoPicture(ed, vis, c, '되돌리기 뒤');
  c.done();
}

// ─── 2. 끌어 사각형을 그려 넣기 ───────────────────────────

export async function insertDrag({ ed, fx, tag }) {
  const c = new Checks();
  const vis = await visiblePageRegion(ed);
  const P = pointIn(vis.region, 0.3, 0.22);
  const W = Math.round(Math.min(160, vis.region.width * 0.3));
  const H = Math.round(Math.min(100, vis.region.height * 0.3));
  const Q = { x: P.x + W, y: P.y + H };
  await assertEditorAt(ed, P, '끌기 시작점');
  const n0 = await imageCount(ed);
  await pickImage(ed, fx.png);
  await guardScroll(ed, c, '그림 넣기(끌기)', async () => {
    await drag(ed, P, Q, 8);
    await waitFor(async () => (await imageCount(ed)) > n0, 15_000, '그림이 문서에 생김');
    await settle(ed, 400);
  });
  await healthy(ed, '그림 넣기(끌기)');
  const { box, png } = await mustFindPicture(ed, vis, '끌어 넣기', `${tag}-insertDrag`);
  const R = rectOf(P, Q);
  c.near(box.left, R.left, TOL, `왼쪽 = 끈 사각형 (그림 ${fmtBox(box)}, 끈 ${fmtBox(R)})`);
  c.near(box.top, R.top, TOL, '위쪽 = 끈 사각형');
  c.near(box.right, R.right, TOL, '오른쪽 = 끈 사각형');
  c.near(box.bottom, R.bottom, TOL, '아래쪽 = 끈 사각형');
  if (c.fails.length) await saveShot(png, `${tag}-insertDrag`);
  await undo(ed);
  await healthy(ed, '되돌리기(끌어 넣기)');
  c.ok((await imageCount(ed)) === n0, '되돌리기로 그림이 없어져야 한다');
  c.done();
}

// ─── 3. 그림 끌어 옮기기 + 손잡이 정렬 ─────────────────────

export async function movePicture({ ed, fx, tag }) {
  const c = new Checks();
  const { vis, P } = await pictureSpot(ed, 0.25, 0.2);
  await insertPictureAt(ed, fx, P, c);
  const { box: b0 } = await mustFindPicture(ed, vis, '옮기기 준비', `${tag}-move0`);
  const center = { x: Math.round((b0.left + b0.right) / 2), y: Math.round((b0.top + b0.bottom) / 2) };
  // 그림 픽셀 가운데를 눌러 고른다
  await ed.page.mouse.click(center.x, center.y);
  await sleep(250);
  c.ok((await selectedRef(ed))?.type === 'image', `그림 픽셀 가운데(${center.x},${center.y})를 누르면 그림이 골라져야 한다`);
  const d = { x: 60, y: 40 };
  await drag(ed, center, { x: center.x + d.x, y: center.y + d.y }, 10);
  await healthy(ed, '그림 끌기');
  const { box: b1, png } = await mustFindPicture(ed, vis, '끈 뒤', `${tag}-move1`);
  c.near(b1.left - b0.left, d.x, TOL, `가로로 끈 만큼 옮겨짐 (앞 ${fmtBox(b0)} → 뒤 ${fmtBox(b1)})`);
  c.near(b1.top - b0.top, d.y, TOL, '세로로 끈 만큼 옮겨짐');
  c.near(b1.width, b0.width, 1.5, '옮겨도 너비 그대로');
  // 선택 손잡이(오버레이)가 그려진 그림 모서리에 붙어 있어야 한다
  const hs = await handleCenters(ed);
  c.ok(!!hs.nw && !!hs.se, `옮긴 뒤 선택 손잡이가 보여야 한다(${Object.keys(hs).join(',')})`);
  if (hs.nw && hs.se) {
    c.near(hs.nw.x, b1.left, TOL, '왼쪽 위 손잡이 x = 그림 왼쪽');
    c.near(hs.nw.y, b1.top, TOL, '왼쪽 위 손잡이 y = 그림 위쪽');
    c.near(hs.se.x, b1.right, TOL, '오른쪽 아래 손잡이 x = 그림 오른쪽');
    c.near(hs.se.y, b1.bottom, TOL, '오른쪽 아래 손잡이 y = 그림 아래쪽');
  }
  if (c.fails.length) await saveShot(png, `${tag}-move1`);
  await undo(ed);
  await healthy(ed, '되돌리기(끌기)');
  const { box: b2 } = await mustFindPicture(ed, vis, '끌기 되돌린 뒤', `${tag}-move2`);
  c.near(b2.left, b0.left, 1.5, `되돌리기로 제자리 (${fmtBox(b2)})`);
  c.near(b2.top, b0.top, 1.5, '되돌리기로 제자리(세로)');
  await undo(ed);
  c.done();
}

// ─── 4. 모서리 손잡이로 크기 조절 ─────────────────────────

export async function resizePicture({ ed, fx, tag }) {
  const c = new Checks();
  const { vis, P } = await pictureSpot(ed, 0.25, 0.2);
  await insertPictureAt(ed, fx, P, c);
  const { box: b0 } = await mustFindPicture(ed, vis, '크기 조절 준비', `${tag}-resize0`);
  await ed.page.mouse.click(Math.round((b0.left + b0.right) / 2), Math.round((b0.top + b0.bottom) / 2));
  await sleep(250);
  c.ok((await selectedRef(ed))?.type === 'image', '그림이 골라져야 한다');
  // 사용자는 눈에 보이는 모서리를 잡는다 — 그려진 그림의 오른쪽 아래 모서리(픽셀)
  const corner = { x: Math.round(b0.right) - 1, y: Math.round(b0.bottom) - 1 };
  const d = { x: 50, y: 30 };
  await drag(ed, corner, { x: corner.x + d.x, y: corner.y + d.y }, 10);
  await healthy(ed, '모서리 손잡이 끌기');
  const { box: b1, png } = await mustFindPicture(ed, vis, '크기 조절 뒤', `${tag}-resize1`);
  c.near(b1.left, b0.left, TOL, `왼쪽은 그대로 (앞 ${fmtBox(b0)} → 뒤 ${fmtBox(b1)})`);
  c.near(b1.top, b0.top, TOL, '위쪽은 그대로');
  c.near(b1.width - b0.width, d.x, TOL, '너비가 끈 만큼 늘어남');
  c.near(b1.height - b0.height, d.y, TOL, '높이가 끈 만큼 늘어남');
  if (c.fails.length) await saveShot(png, `${tag}-resize1`);
  await undo(ed);
  await healthy(ed, '되돌리기(크기)');
  const { box: b2 } = await mustFindPicture(ed, vis, '크기 되돌린 뒤', `${tag}-resize2`);
  c.near(b2.width, b0.width, 1.5, `되돌리기로 원래 크기 (${fmtBox(b2)})`);
  await undo(ed);
  c.done();
}

// ─── 5. 도형 끌어 그리기 ─────────────────────────────────

/** 도형 하나를 그려 새로 생긴 픽셀 상자를 돌려준다. kind: rectangle|ellipse|line|polygon */
async function drawAndMeasure(ed, kind, R, base, vis, c = null) {
  const n0 = await shapeCount(ed);
  await pickShape(ed, kind);
  await guardScroll(ed, c, `${kind} 그리기`, () => drawStroke(ed, kind, R));
  await waitFor(async () => (await shapeCount(ed)) > n0, 8000, `${kind} 도형이 문서에 생김`).catch(() => {});
  const made = (await shapeCount(ed)) > n0;
  await settle(ed, 300);
  const png = await capture(ed, { clean: true });
  return { made, box: diffBox(base, png, bandOf(vis)), png };
}

async function drawStroke(ed, kind, R) {
  if (kind === 'polygon') {
    const m = ed.page.mouse;
    const t1 = { x: Math.round((R.left + R.right) / 2), y: R.top };
    await m.click(t1.x, t1.y); await sleep(120);
    await m.move(R.right, R.bottom, { steps: 3 });
    await m.click(R.right, R.bottom); await sleep(120);
    await m.move(R.left, R.bottom, { steps: 3 });
    await m.click(R.left, R.bottom, { count: 2 }); await sleep(300);
  } else {
    await drag(ed, { x: R.left, y: R.top }, { x: R.right, y: R.bottom }, 8);
  }
}

function checkInRect(c, kind, box, R) {
  if (!box) { c.ok(false, `${kind}: 화면에 새로 그려진 픽셀이 없다(끈 사각형 ${fmtBox(R)})`); return; }
  c.near(box.left, R.left, TOL, `${kind} 왼쪽 선 = 끈 사각형 (그려짐 ${fmtBox(box)}, 끈 ${fmtBox(R)})`);
  c.near(box.top, R.top, TOL, `${kind} 위쪽 선 = 끈 사각형`);
  c.near(box.right, R.right, TOL, `${kind} 오른쪽 선 = 끈 사각형`);
  c.near(box.bottom, R.bottom, TOL, `${kind} 아래쪽 선 = 끈 사각형`);
}

async function shapeSpot(ed, relX, relY) {
  const vis = await visiblePageRegion(ed);
  const g = vis.region;
  // 세로로는 첫 글줄 바로 아래 빈 줄 자리 — 도형이 글줄과 겹치면 글 감싸기 결함(5w)이 픽셀 차이에 섞인다
  const pre = await capture(ed, { clean: true });
  const line = firstTextLine(pre, { left: g.left + g.width * 0.15, right: g.right - g.width * 0.15, top: g.top + 5, bottom: g.bottom });
  const P = pointIn(g, relX, relY);
  if (line) P.y = Math.round(line.bottom + 10);
  const W = Math.round(Math.min(180, g.width * 0.25));
  const H = Math.round(Math.min(70, g.height * 0.2));
  const R = rectOf(P, { x: P.x + W, y: P.y + H });
  await assertEditorAt(ed, P, '그리기 시작점');
  await assertEditorAt(ed, { x: R.right, y: R.bottom }, '그리기 끝점');
  return { vis, R };
}

export function drawShapeAction(kinds) {
  return async function drawShapes({ ed, tag }) {
    const c = new Checks();
    for (const kind of kinds) {
      const { vis, R } = await shapeSpot(ed, 0.45, 0.25);
      const base = await capture(ed, { clean: true });
      const n0 = await shapeCount(ed);
      const before = await listObjects(ed, ['shape', 'line', 'group']);
      const { made, box, png } = await drawAndMeasure(ed, kind, R, base, vis, c);
      await healthy(ed, `${kind} 그리기`);
      c.ok(made, `${kind}: 문서에 도형이 생겨야 한다`);
      checkInRect(c, kind, box, R);
      if (made && ed.cond.scroll === 'page3') {
        const o = await newest(ed, ['shape', 'line', 'group'], before);
        const want = await pageAtClient(ed, { x: R.left, y: R.top });
        c.ok(o.page === want, `${kind}: 그린 쪽(${want + 1}쪽)에 들어가야 한다 — 엔진은 ${o.page + 1}쪽 (x=${Math.round(o.x)}, y=${Math.round(o.y)})`);
      }
      if (c.fails.length) { await saveShot(base, `${tag}-${kind}-base`); await saveShot(png, `${tag}-${kind}`); }
      if (made) {
        await undo(ed);
        await healthy(ed, `되돌리기(${kind})`);
        c.ok((await shapeCount(ed)) === n0, `${kind}: 되돌리기로 도형이 없어져야 한다`);
        const after = await capture(ed, { clean: true });
        const left = diffBox(base, after, bandOf(vis));
        c.ok(!left || left.n < 6, `${kind}: 되돌린 뒤 화면에 도형 픽셀이 남았다 ${fmtBox(left)}`);
      } else {
        await ed.page.keyboard.press('Escape');
        await sleep(200);
      }
    }
    c.done();
  };
}

// ─── 5b. 연결선 — 두 사각형의 연결점 잇기 ───────────────────

export async function drawConnector({ ed, tag }) {
  const c = new Checks();
  const vis = await visiblePageRegion(ed);
  const g = vis.region;
  const W = Math.round(Math.min(110, g.width * 0.12));
  const H = Math.round(Math.min(60, g.height * 0.1));
  // 글(왼쪽 짧은 줄)에서 떨어진 오른쪽 절반에 그린다 — 글 감싸기 결함(5w)이 연결선 판정을 가리지 않게
  // 세로로는 첫 글줄 바로 아래 빈 줄 자리 — 도형이 글줄과 겹치지 않게(글 감싸기 결함 5w 와 떼어 본다)
  const pre = await capture(ed, { clean: true });
  const line = firstTextLine(pre, { left: g.left + g.width * 0.15, right: g.right - g.width * 0.15, top: g.top + 5, bottom: g.bottom });
  const y0 = line ? Math.round(line.bottom + 10) : pointIn(g, 0, 0.25).y;
  const A0 = { x: pointIn(g, 0.55, 0).x, y: y0 };
  const A = rectOf(A0, { x: A0.x + W, y: A0.y + H });
  const B0 = { x: pointIn(g, 0.8, 0).x, y: y0 };
  const B = rectOf(B0, { x: B0.x + W, y: B0.y + H });
  await assertEditorAt(ed, { x: B.right, y: B.bottom }, '둘째 사각형 끝점');
  const n0 = await shapeCount(ed);
  const base0 = await capture(ed, { clean: true });
  const ra = await drawAndMeasure(ed, 'rectangle', A, base0, vis, c);
  const rb = await drawAndMeasure(ed, 'rectangle', B, ra.png, vis, c);
  c.ok(ra.made && rb.made, '연결할 사각형 둘이 생겨야 한다');
  checkInRect(c, '사각형 A', ra.box, A);
  checkInRect(c, '사각형 B', rb.box, B);
  if (ra.box && rb.box) {
    // 연결점은 그려진 사각형(픽셀)의 오른쪽 가운데 → 왼쪽 가운데
    const s = { x: Math.round(ra.box.right) - 1, y: Math.round((ra.box.top + ra.box.bottom) / 2) };
    const e = { x: Math.round(rb.box.left), y: Math.round((rb.box.top + rb.box.bottom) / 2) };
    const base = await capture(ed, { clean: true });
    await pickShape(ed, 'connector-straight');
    const m = ed.page.mouse;
    await guardScroll(ed, c, '연결선 그리기', async () => {
      await m.move(s.x, s.y, { steps: 3 }); await sleep(150);
      await m.click(s.x, s.y); await sleep(200);
      await m.move(e.x, e.y, { steps: 6 }); await sleep(150);
      await m.click(e.x, e.y); await sleep(400);
    });
    await healthy(ed, '연결선 그리기');
    const made = (await shapeCount(ed)) > n0 + 2;
    c.ok(made, '연결선이 문서에 생겨야 한다');
    const png = await capture(ed, { clean: true });
    const box = diffBox(base, png, bandOf(vis));
    if (!box) c.ok(false, `연결선: 화면에 새로 그려진 픽셀이 없다 (잇는 점 ${s.x},${s.y} → ${e.x},${e.y})`);
    else {
      c.near(box.left, s.x, 4, `연결선 왼쪽 끝 = 사각형 A 오른쪽 (그려짐 ${fmtBox(box)})`);
      c.near(box.right, e.x, 4, '연결선 오른쪽 끝 = 사각형 B 왼쪽');
      c.near((box.top + box.bottom) / 2, (s.y + e.y) / 2, 4, '연결선 높이 = 두 연결점 높이');
    }
    if (c.fails.length) { await saveShot(base, `${tag}-connector-base`); await saveShot(png, `${tag}-connector`); }
    if (made) await undo(ed);
  }
  // 사각형 둘 되돌리기
  for (let i = 0; i < 2; i++) await undo(ed);
  await healthy(ed, '되돌리기(연결선·사각형)');
  c.ok((await shapeCount(ed)) === n0, `되돌리기로 도형이 모두 없어져야 한다(${await shapeCount(ed)}개 남음)`);
  c.done();
}

// ─── 6. 확대를 바꾼 뒤 이미 있는 그림 누르기·끌기 ─────────────

const ALT_ZOOM = { 50: 150, 100: 200, 150: 'fit-width', 200: 100, 'fit-page': 150, 'fit-width': 50 };

export async function zoomThenHit({ ed, fx, tag }) {
  const c = new Checks();
  const { P } = await pictureSpot(ed, 0.3, 0.3);
  const pic = await insertPictureAt(ed, fx, P);
  await ed.page.keyboard.press('Escape');
  await sleep(200);
  const alt = ALT_ZOOM[ed.cond.zoom];
  await applyZoom(ed, alt);
  await settle(ed, 500);
  await healthy(ed, `확대 바꾸기(${alt})`);
  let vis = await visiblePageRegion(ed);
  let png = await capture(ed, { clean: true });
  let box = magentaBox(png, bandOf(vis));
  const touches = (b) => !b || b.left < vis.band.left + 3 || b.right > vis.band.right - 3 || b.top < vis.band.top + 3 || b.bottom > vis.band.bottom - 3;
  if (touches(box)) {
    // 확대를 바꾸면 화면이 그림에서 벗어날 수 있다 — 그림이 보이게 스크롤(준비 단계, 엔진 자리 사용)
    await inPage(ed, (ih, wasm, o) => {
      const z = ih.viewportManager.getZoom();
      const cont = ih.container;
      cont.scrollTop = Math.max(0, ih.virtualScroll.getPageOffset(o.page) + (o.y + o.h / 2) * z - cont.clientHeight / 2);
      const sc = cont.querySelector('#scroll-content');
      const left = ih.virtualScroll.getPageLeftResolved(o.page, sc.clientWidth) + (o.x + o.w / 2) * z;
      cont.scrollLeft = Math.max(0, left - cont.clientWidth / 3);
      cont.dispatchEvent(new Event('scroll'));
    }, pic);
    await settle(ed, 600);
    vis = await visiblePageRegion(ed);
    png = await capture(ed, { clean: true });
    box = magentaBox(png, bandOf(vis));
  }
  const zoom = await currentZoom(ed);
  if (!box) { await saveShot(png, `${tag}-zoomHit`); throw new Error(`확대 ${alt} 뒤 화면에 그림 픽셀이 없다`); }
  c.near(box.width, PIC_W * zoom, TOL, `확대 ${Math.round(zoom * 100)}% 에서 그림 너비 = 원본 × 확대 (${fmtBox(box)})`);
  const center = { x: Math.round((box.left + box.right) / 2), y: Math.round((box.top + box.bottom) / 2) };
  await assertEditorAt(ed, center, '그림 가운데');
  await ed.page.mouse.click(center.x, center.y);
  await sleep(250);
  await healthy(ed, '확대 뒤 그림 누르기');
  c.ok((await selectedRef(ed))?.type === 'image', `확대 바꾼 뒤 그림 픽셀(${center.x},${center.y})을 누르면 그림이 골라져야 한다`);
  const d = { x: 40, y: 30 };
  await drag(ed, center, { x: center.x + d.x, y: center.y + d.y }, 10);
  await healthy(ed, '확대 뒤 그림 끌기');
  const png1 = await capture(ed, { clean: true });
  const b1 = magentaBox(png1, bandOf(vis));
  if (!b1) c.ok(false, '끈 뒤 그림 픽셀이 없다');
  else {
    c.near(b1.left - box.left, d.x, TOL, `확대 뒤 끌기 가로 (${fmtBox(box)} → ${fmtBox(b1)})`);
    c.near(b1.top - box.top, d.y, TOL, '확대 뒤 끌기 세로');
  }
  if (c.fails.length) { await saveShot(png, `${tag}-zoomHit0`); await saveShot(png1, `${tag}-zoomHit1`); }
  await undo(ed);
  await undo(ed);
  c.ok((await imageCount(ed)) === 0, '되돌리기 두 번으로 끌기·넣기가 모두 취소되어야 한다');
  await applyZoom(ed, ed.cond.zoom);
  c.done();
}

// ─── 5w. 글 바로 옆에 도형을 그려도 글이 움직이지 않는다 ─────────
// 한컴: 새로 그린 그리기 개체는 "글 앞으로" — 본문 글은 그대로다.

/** 캡처의 영역 안에서 첫 글줄(어두운 픽셀 덩어리)의 경계 상자(CSS px). */
function firstTextLine(png, region) {
  const s = png.scale;
  const x0 = Math.floor(region.left * s), x1 = Math.ceil(region.right * s);
  const y0 = Math.floor(region.top * s), y1 = Math.ceil(region.bottom * s);
  const d = png.data;
  let top = -1, bottom = -1, minX = Infinity, maxX = -1;
  for (let y = y0; y < y1; y++) {
    let any = false;
    for (let x = x0; x < x1; x++) {
      const i = (y * png.width + x) * 4;
      if (d[i] < 110 && d[i + 1] < 110 && d[i + 2] < 110) { any = true; if (x < minX) minX = x; if (x > maxX) maxX = x; }
    }
    if (any) { if (top < 0) top = y; bottom = y; } else if (top >= 0 && y - bottom > 3 * s) break;
  }
  if (top < 0) return null;
  return { left: minX / s, right: (maxX + 1) / s, top: top / s, bottom: (bottom + 1) / s };
}

export async function shapeBesideText({ ed, tag }) {
  const c = new Checks();
  const vis = await visiblePageRegion(ed);
  const base = await capture(ed, { clean: true });
  // 쪽 꺾쇠(여백 표시)를 피하려고 쪽 안쪽 띠에서 찾는다
  const inner = { left: vis.region.left + vis.region.width * 0.15, right: vis.region.right - vis.region.width * 0.15, top: vis.region.top + 5, bottom: vis.region.bottom };
  const line = firstTextLine(base, inner);
  if (!line) throw new Error('화면에서 글줄을 찾지 못했다');
  const P = { x: Math.round(line.right + 40), y: Math.round(line.top - 8) };
  const R = rectOf(P, { x: P.x + 110, y: P.y + 70 });
  await assertEditorAt(ed, P, '그리기 시작점');
  const n0 = await shapeCount(ed);
  const { made, box, png } = await drawAndMeasure(ed, 'rectangle', R, base, vis);
  await healthy(ed, '글 옆 사각형 그리기');
  c.ok(made, '사각형이 생겨야 한다');
  const textNow = firstTextLine(png, { ...inner, right: R.left - 2 });
  c.ok(!!textNow, '글줄이 그대로 보여야 한다');
  if (textNow) {
    c.near(textNow.left, line.left, 1.5, `글줄 왼쪽이 그대로 (앞 ${fmtBox({ ...line, width: line.right - line.left, height: line.bottom - line.top })})`);
    c.near(textNow.right, line.right, 1.5, '글줄 오른쪽이 그대로 — 도형을 그렸다고 글자 사이가 벌어지면 안 된다');
  }
  checkInRect(c, '글 옆 사각형(바뀐 픽셀 = 도형뿐)', box, R);
  if (made) {
    const props = await inPage(ed, (ih, wasm) => {
      const r = ih.cursor.getSelectedPictureRef?.();
      if (!r) return null;
      const p = wasm.getShapeProperties(r.sec, r.ppi, r.ci);
      return { textWrap: p.textWrap, treatAsChar: p.treatAsChar };
    });
    c.ok(props?.textWrap === 'InFrontOfText', `새 도형의 본문과의 배치는 "글 앞으로"여야 한다(한컴 기본) — 지금 ${props?.textWrap}`);
  }
  if (c.fails.length) { await saveShot(base, `${tag}-beside-base`); await saveShot(png, `${tag}-beside`); }
  if (made) await undo(ed);
  c.ok((await shapeCount(ed)) === n0, '되돌리기로 도형이 없어져야 한다');
  c.done();
}

// ─── 7~9. 글·머리말 (그림·도형 밖 기능을 같은 조건으로 훑는다) ─────────────

/** 쪽 좌표 → 화면 좌표(누를 자리를 고르는 데만 쓴다; 판정은 엔진 상태·스크롤·화면 픽셀). */
async function pageToClient(ed, page, x, y) {
  return inPage(ed, (ih, wasm, a) => {
    const sc = ih.container.querySelector('#scroll-content');
    const r = sc.getBoundingClientRect();
    const z = ih.viewportManager.getZoom();
    return {
      x: r.left + ih.virtualScroll.getPageLeftResolved(a.page, sc.clientWidth) + a.x * z,
      y: r.top + ih.virtualScroll.getPageOffset(a.page) + a.y * z,
    };
  }, { page, x, y });
}

/** 화면에 보이는 쪽에서 글이 있는 줄 하나(엔진 문단·쪽 좌표). */
async function visibleTextLine(ed, vis, needText = true) {
  const page = await pageAtClient(ed, { x: (vis.region.left + vis.region.right) / 2, y: (vis.region.top + vis.region.bottom) / 2 });
  return inPage(ed, (ih, wasm, a) => {
    const z = ih.viewportManager.getZoom();
    const sc = ih.container.querySelector('#scroll-content');
    const r = sc.getBoundingClientRect();
    const n = wasm.getParagraphCount ? wasm.getParagraphCount(0) : 400;
    for (let p = 0; p < n; p++) {
      let text = '';
      try { text = wasm.getTextRange(0, p, 0, 40); } catch { break; }
      if (a.needText && !text.startsWith('Line')) continue;
      const rc = wasm.getCursorRect(0, p, 0);
      if (rc.pageIndex !== a.page) continue;
      const y = r.top + ih.virtualScroll.getPageOffset(rc.pageIndex) + (rc.y + rc.height / 2) * z;
      if (y < a.top + 30 || y > a.bottom - 30) continue;
      const end = wasm.getCursorRect(0, p, text.length);
      const left = r.left + ih.virtualScroll.getPageLeftResolved(rc.pageIndex, sc.clientWidth);
      return { para: p, text, page: rc.pageIndex, y, x0: left + rc.x * z, x1: left + end.x * z, h: rc.height * z };
    }
    return null;
  }, { page, top: vis.region.top, bottom: vis.region.bottom, needText });
}

async function caretInfo(ed) {
  return inPage(ed, (ih) => {
    const r = ih.cursor.getRect();
    const pos = ih.cursor.getPosition();
    return { page: r?.pageIndex, para: pos.paragraphIndex, off: pos.charOffset, hf: ih.cursor.isInHeaderFooter(), sel: ih.cursor.hasSelection() };
  });
}

/** 7. 보이는 글줄 끝을 눌러 타자 — 캐럿이 그 줄로, 글자가 그 문단에, 화면은 그대로. */
export async function clickAndType({ ed }) {
  const c = new Checks();
  const vis = await visiblePageRegion(ed);
  const line = (await visibleTextLine(ed, vis)) ?? (await visibleTextLine(ed, vis, false));
  if (!line) throw new Error('보이는 쪽에 글줄이 없다');
  const P = { x: Math.round(line.x1 + 30), y: Math.round(line.y) };
  await assertEditorAt(ed, P, '누를 자리');
  await guardScroll(ed, c, '글줄 누르기', async () => { await ed.page.mouse.click(P.x, P.y); await settle(ed, 250); });
  const k = await caretInfo(ed);
  c.ok(k.para === line.para && k.off === line.text.length, `누른 줄 끝에 캐럿: 기대 문단 ${line.para}/${line.text.length}, 실제 ${k.para}/${k.off}`);
  c.ok(k.page === line.page, `캐럿이 누른 쪽에: ${k.page} ≠ ${line.page}`);
  await guardScroll(ed, c, '타자', async () => { await ed.page.keyboard.type('QZ', { delay: 30 }); await settle(ed, 300); });
  const t = await inPage(ed, (ih, wasm, p) => wasm.getTextRange(0, p, 0, 60), line.para);
  c.ok(t === `${line.text}QZ`, `친 글자가 누른 문단 끝에: ${JSON.stringify(t)}`);
  await guardScroll(ed, c, '되돌리기(타자)', async () => { await undo(ed); });
  const t2 = await inPage(ed, (ih, wasm, p) => wasm.getTextRange(0, p, 0, 60), line.para);
  c.ok(t2 === line.text, `되돌리면 원래 글: ${JSON.stringify(t2)}`);
  c.done();
}

/** 8. 보이는 글줄을 끌어 고르기 — 고른 글이 끈 범위, 화면은 그대로, 선택 상자가 그 줄 위에. */
export async function dragSelectText({ ed }) {
  const c = new Checks();
  const vis = await visiblePageRegion(ed);
  const line = await visibleTextLine(ed, vis);
  if (!line) { console.log('      [건너뜀] 보이는 쪽에 글줄이 없다(확대가 커서 빈 줄만 보임)'); c.done(); return; }
  const a = { x: Math.round(line.x0 - 2), y: Math.round(line.y) };
  const b = { x: Math.round(line.x1 + 2), y: Math.round(line.y) };
  await guardScroll(ed, c, '글 끌어 고르기', async () => { await drag(ed, a, b, 8); await settle(ed, 300); });
  const s = await inPage(ed, (ih) => {
    const sel = ih.cursor.getSelectionOrdered?.() ?? ih.cursor.getSelection?.();
    const rects = [...document.querySelectorAll('.selection-highlight, .selection-rect, [data-selection-rect]')].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
    return { has: ih.cursor.hasSelection(), sel: sel && JSON.parse(JSON.stringify(sel)), rects: rects.map((r) => ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right })) };
  });
  c.ok(s.has, '선택이 생겨야 한다');
  const st = s.sel?.start ?? s.sel?.[0]; const en = s.sel?.end ?? s.sel?.[1];
  if (st && en) {
    c.ok(st.paragraphIndex === line.para && en.paragraphIndex === line.para, `고른 범위가 그 문단: ${JSON.stringify([st.paragraphIndex, en.paragraphIndex])} 기대 ${line.para}`);
    c.ok(Math.min(st.charOffset, en.charOffset) === 0 && Math.max(st.charOffset, en.charOffset) === line.text.length, `줄 전체를 골라야 한다: ${st.charOffset}~${en.charOffset} / ${line.text.length}`);
  }
  if (s.rects.length) {
    const ys = s.rects.map((r) => (r.top + r.bottom) / 2);
    c.ok(ys.some((y) => Math.abs(y - line.y) <= Math.max(6, line.h)), `선택 상자가 그 줄 위에: 줄 y ${Math.round(line.y)}, 상자 ${ys.map(Math.round)}`);
  }
  await ed.page.keyboard.press('ArrowRight'); await settle(ed, 150);
  c.done();
}

/** 9. 보이는 쪽 머리말 자리를 두 번 눌러 머리말에 들어가 타자 → 나오기 — 쪽·화면 그대로. */
export async function headerDoubleClick({ ed }) {
  const c = new Checks();
  const vis = await visiblePageRegion(ed);
  const page = await pageAtClient(ed, { x: (vis.region.left + vis.region.right) / 2, y: (vis.region.top + vis.region.bottom) / 2 });
  // 머리말이 있어야 두 번 눌러 들어간다(한컴도 없는 머리말은 만들지 않는다) — 명령으로 만들고 나온다(준비 단계)
  const st0 = await inPage(ed, (ih) => ih.container.scrollTop);
  await inPage(ed, () => window.rhwpStudio.automation.execute('page:header-create'));
  await settle(ed, 400);
  await ed.page.keyboard.type('H0', { delay: 20 });
  await press(ed, 'Shift', 'Escape'); await settle(ed, 300);
  await inPage(ed, (ih, wasm, t) => { ih.container.scrollTop = t; ih.container.dispatchEvent(new Event('scroll')); }, st0);
  await settle(ed, 400);
  const info = await inPage(ed, (ih, wasm, p) => wasm.getPageInfo(p), page);
  const hy = (info.marginTop ?? 40) + (info.marginHeader ?? 40) / 2;
  let P = await pageToClient(ed, page, (info.marginLeft ?? 100) + 60, hy);
  if (P.y < vis.band.top + 10 || P.y > vis.band.bottom - 10) {
    // 머리말 자리가 화면 밖 — 그 쪽 머리 부분이 보이게(준비 단계)
    await inPage(ed, (ih, wasm, p) => { const c2 = ih.container; c2.scrollTop = Math.max(0, ih.virtualScroll.getPageOffset(p) - 40); c2.dispatchEvent(new Event('scroll')); }, page);
    await settle(ed, 500);
    P = await pageToClient(ed, page, (info.marginLeft ?? 100) + 60, hy);
  }
  // 보던 쪽 본문에 캐럿을 둔다(사용자는 보던 자리에서 머리말로 들어간다)
  {
    const v2 = await visiblePageRegion(ed);
    const ln = (await visibleTextLine(ed, v2)) ?? (await visibleTextLine(ed, v2, false));
    if (ln) { await ed.page.mouse.click(Math.round(ln.x1 + 20), Math.round(ln.y)); await settle(ed, 250); }
  }
  const body0 = await caretInfo(ed);
  // 머리말은 구역 첫 쪽에서 대표 편집한다(#4121) — 다른 쪽에서 들어가면 화면이 첫 쪽으로 가는 것은 설계다
  const representative = await inPage(ed, (ih, wasm) => { try { return wasm.getHeaderFooterPreviewPage(0); } catch { return 0; } });
  const enter = async () => { await ed.page.mouse.click(P.x, P.y, { count: 2 }); await settle(ed, 500); };
  if (representative === page) await guardScroll(ed, c, '머리말 두 번 누르기', enter); else await enter();
  let k = await caretInfo(ed);
  if (!k.hf) {
    const dbg = await inPage(ed, (ih, wasm, a) => {
      const sc = ih.container.querySelector('#scroll-content'); const r = sc.getBoundingClientRect(); const z = ih.viewportManager.getZoom();
      const pi = ih.virtualScroll.getPageAtPoint(a.x - r.left, a.y - r.top);
      const px = (a.x - r.left - ih.virtualScroll.getPageLeftResolved(pi, sc.clientWidth)) / z; const py = (a.y - r.top - ih.virtualScroll.getPageOffset(pi)) / z;
      return { pi, px, py, hit: wasm.hitTestHeaderFooter(pi, px, py), info: wasm.getPageInfo(pi), top: document.elementFromPoint(a.x, a.y)?.id || document.elementFromPoint(a.x, a.y)?.className };
    }, P);
    console.log('      [관찰] 머리말 두 번 누르기 자리', JSON.stringify({ pi: dbg.pi, hit: dbg.hit, top: dbg.top }));
  }
  c.ok(k.hf, '머리말 편집에 들어가야 한다');
  c.ok(k.page === representative, `머리말 캐럿이 대표 쪽에: ${k.page} ≠ ${representative}`);
  await guardScroll(ed, c, '머리말 타자', async () => { await ed.page.keyboard.type('HX', { delay: 30 }); await settle(ed, 300); });
  const h = await inPage(ed, (ih, wasm) => { try { return JSON.parse(wasm.getHeaderFooter(0, true, 0)); } catch { return null; } });
  c.ok(h?.text?.includes('HX'), `머리말 글: ${h?.text}`);
  if (representative === page) {
    await guardScroll(ed, c, '머리말 나오기', async () => { await press(ed, 'Shift', 'Escape'); await settle(ed, 300); });
  } else {
    await press(ed, 'Shift', 'Escape'); await settle(ed, 500);
  }
  k = await caretInfo(ed);
  c.ok(!k.hf, '머리말에서 나와야 한다');
  // 두 번 누르기의 첫 누름이 본문 캐럿을 그 쪽 첫 자리로 옮긴다 — 정확한 글자 자리 대신 보던 쪽인지만 본다
  if (k.para !== body0.para) console.log(`      [관찰] 나온 자리 ${k.para}/${k.off} (들어가기 전 ${body0.para}/${body0.off})`);
  c.ok(k.page === page, `나온 뒤 캐럿이 보던 쪽에: ${k.page} ≠ ${page}`);
  const shown = await inPage(ed, (ih) => { const r = ih.cursor.getRect(); const z = ih.viewportManager.getZoom(); const y = ih.virtualScroll.getPageOffset(r.pageIndex) + r.y * z; return y >= ih.container.scrollTop && y <= ih.container.scrollTop + ih.container.clientHeight; });
  c.ok(shown, '나온 뒤 캐럿이 화면에 보인다');
  // 머리말 만들기·타자를 모두 되돌린다
  for (let i = 0; i < 6; i++) {
    const hh = await inPage(ed, (ih, wasm) => { try { return JSON.parse(wasm.getHeaderFooter(0, true, 0)); } catch { return null; } });
    if (!hh?.exists) break;
    await undo(ed);
  }
  if (await inPage(ed, (ih) => ih.cursor.isInHeaderFooter())) { await press(ed, 'Shift', 'Escape'); await settle(ed); }
  const h2 = await inPage(ed, (ih, wasm) => { try { return JSON.parse(wasm.getHeaderFooter(0, true, 0)); } catch { return null; } });
  c.ok(!h2?.exists, `되돌리면 머리말이 없어야 한다: ${JSON.stringify(h2)}`);
  c.done();
}
