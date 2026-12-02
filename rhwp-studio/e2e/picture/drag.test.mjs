// 끌기 세부 — 놓은 결과가 예비 테두리와 같은지(배치 4 × 정렬 3 × 기준 4), Esc 취소, 창 밖에서 놓기, 가장자리 자동 스크롤.
import {
  act, assert, bringIntoView, clickPicture, defineTest, dialogOk, dialogSet, docWithLines, handlePoint, inPage,
  insertImageViaRibbon, listPictures, markDialog, near, openPropsDialogByContextMenu, pageToClient,
  pageToClientNoScroll, propsOf, scrollPagePointTo, selectedRef, sleep, visibleBand,
} from './lib.mjs';

const first = async (ed) => (await listPictures(ed))[0];

async function previewRect(ed) {
  return inPage(ed, (ih) => {
    const el = ih.pictureObjectRenderer?.previewEl;
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
}

async function pictureClientRect(ed, pic) {
  const a = await pageToClientNoScroll(ed, pic.page, pic.x, pic.y);
  const b = await pageToClientNoScroll(ed, pic.page, pic.x + pic.w, pic.y + pic.h);
  return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
}

/** 그림 가운데를 잡고 (dx,dy) 끈 뒤 놓기 직전 예비 테두리와 놓은 뒤 그림 상자를 돌려준다. */
async function dragAndCompare(ed, dx, dy) {
  const c = await first(ed);
  await bringIntoView(ed, c);
  const c2 = await first(ed);
  const a = await pageToClientNoScroll(ed, c2.page, c2.x + c2.w / 2, c2.y + c2.h / 2);
  const { mouse } = ed.page;
  await mouse.move(a.x, a.y);
  await mouse.down();
  for (let i = 1; i <= 8; i++) { await mouse.move(a.x + (dx * i) / 8, a.y + (dy * i) / 8); await sleep(16); }
  await sleep(60);
  const preview = await previewRect(ed);
  await mouse.up();
  await sleep(200);
  const after = await first(ed);
  return { preview, result: await pictureClientRect(ed, after), before: c2, after };
}

export default [
  defineTest('끌기: 놓은 결과가 놓기 직전 예비 테두리와 같다 — 배치 4 × 정렬 3 × 기준 4', async ({ ed, fx }) => {
    await docWithLines(ed, 12);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 300 });
    await clickPicture(ed, pic);
    const mismatches = [];
    const wraps = ['Square', 'TopAndBottom', 'BehindText', 'InFrontOfText'];
    const aligns = [['Left', 'Top'], ['Center', 'Center'], ['Right', 'Bottom']];
    const rels = [['Paper', 'Paper'], ['Page', 'Page'], ['Column', 'Para'], ['Para', 'Para']];
    let n = 0;
    for (const wrap of wraps) {
      for (const [ha, va] of aligns) {
        for (const [hr, vr] of rels) {
          const label = `${wrap}/${ha}-${va}/${hr}-${vr}`;
          await act(ed, `열기 ${label}`, async () => openPropsDialogByContextMenu(ed, await first(ed)), { budget: 2000 });
          await markDialog(ed);
          await dialogSet(ed, `wrap-${wrap}`, true);
          if (wrap !== 'TopAndBottom') await dialogSet(ed, 'horzRel', hr);
          await dialogSet(ed, 'vertRel', vr);
          await dialogSet(ed, 'horzAlign', ha);
          await dialogSet(ed, 'vertAlign', va);
          await dialogSet(ed, 'horzOffset', 0);
          await dialogSet(ed, 'vertOffset', 0);
          await act(ed, `확인 ${label}`, () => dialogOk(ed), { budget: 2000 });
          const dx = (n % 2 ? -1 : 1) * 24;
          const dy = 18;
          const r = await act(ed, `끌기 ${label}`, () => dragAndCompare(ed, dx, dy), { budget: 2000 });
          n++;
          if (!r.preview) { mismatches.push(`${label}: 예비 테두리 없음`); continue; }
          const off = Math.max(Math.abs(r.preview.x - r.result.x), Math.abs(r.preview.y - r.result.y));
          if (off > 2) mismatches.push(`${label}: 예비(${Math.round(r.preview.x)},${Math.round(r.preview.y)}) 결과(${Math.round(r.result.x)},${Math.round(r.result.y)}) 차 ${Math.round(off)}px`);
          // 다음 조합 전에 쪽 안쪽으로 되돌려 둔다(오프셋 0 으로 다시 맞추므로 따로 할 일 없음)
          if (!(await selectedRef(ed))) await clickPicture(ed, await first(ed));
        }
      }
    }
    if (mismatches.length) console.log(`      [불일치 ${mismatches.length}/${n}]\n        ${mismatches.join('\n        ')}`);
    assert(mismatches.length === 0, `예비 테두리와 결과가 다른 조합 ${mismatches.length}/${n}: ${mismatches.slice(0, 6).join(' | ')}`);
  }, { timeoutMs: 900_000 }),

  defineTest('끌기: 끄는 도중 Esc 를 누르면 취소된다(이동·크기 조절·회전)', async ({ ed, fx }) => {
    await docWithLines(ed, 6);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 300 });
    await clickPicture(ed, pic);
    const p0 = await propsOf(ed);
    const { mouse } = ed.page;
    // 이동
    const a = await pageToClient(ed, pic.page, pic.x + pic.w / 2, pic.y + pic.h / 2);
    await mouse.move(a.x, a.y); await mouse.down();
    for (let i = 1; i <= 6; i++) { await mouse.move(a.x + i * 8, a.y + i * 5); await sleep(16); }
    await act(ed, '이동 중 Esc', async () => { await ed.page.keyboard.press('Escape'); await sleep(80); });
    await mouse.move(a.x + 80, a.y + 50); await mouse.up(); await sleep(150);
    let p = await propsOf(ed, pic);
    assert(p.horzOffset === p0.horzOffset && p.vertOffset === p0.vertOffset, `이동 취소 (${p.horzOffset},${p.vertOffset})`);
    assert((await selectedRef(ed))?.type === 'image', 'Esc 로 끌기만 취소되고 그림은 골라진 채');
    assert(!(await previewRect(ed)), '예비 테두리 지워짐');
    // 크기 조절
    const se = await handlePoint(ed, 'se');
    await mouse.move(se.x, se.y); await mouse.down();
    for (let i = 1; i <= 6; i++) { await mouse.move(se.x + i * 6, se.y + i * 4); await sleep(16); }
    await act(ed, '크기 조절 중 Esc', async () => { await ed.page.keyboard.press('Escape'); await sleep(80); });
    await mouse.up(); await sleep(150);
    p = await propsOf(ed, pic);
    assert(p.width === p0.width && p.height === p0.height, `크기 조절 취소 (${p.width}x${p.height})`);
    // 회전
    const rot = await handlePoint(ed, 'rotate');
    await mouse.move(rot.x, rot.y); await mouse.down();
    for (let i = 1; i <= 6; i++) { await mouse.move(rot.x + i * 10, rot.y + i * 6); await sleep(16); }
    await act(ed, '회전 중 Esc', async () => { await ed.page.keyboard.press('Escape'); await sleep(80); });
    await mouse.up(); await sleep(150);
    p = await propsOf(ed, pic);
    assert((p.rotationAngle ?? 0) === 0, `회전 취소 (${p.rotationAngle})`);
  }),

  defineTest('끌기: 창 밖으로 끌고 나가 놓아도 끌기가 끝나고 편집기가 계속 반응한다', async ({ ed, fx }) => {
    await docWithLines(ed, 6);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 300 });
    await clickPicture(ed, pic);
    const a = await pageToClient(ed, pic.page, pic.x + pic.w / 2, pic.y + pic.h / 2);
    const { mouse } = ed.page;
    await mouse.move(a.x, a.y); await mouse.down();
    for (let i = 1; i <= 10; i++) { await mouse.move(a.x - (a.x + 40) * i / 10, a.y); await sleep(16); }
    await act(ed, '창 밖에서 놓기', async () => { await mouse.up(); await sleep(200); });
    const st = await inPage(ed, (ih) => ({ moving: ih.isPictureMoveDragging, state: !!ih.pictureMoveState }));
    assert(!st.moving && !st.state, `끌기 상태가 끝남 (${JSON.stringify(st)})`);
    assert((await listPictures(ed)).length === 1, '그림 하나');
    // 계속 반응: 다시 고르고 끌기
    const now = await first(ed);
    if (now.x + now.w > 0) {
      await act(ed, '다시 고르기', () => clickPicture(ed, now, { x: 0.9, y: 0.5 }));
    }
    await act(ed, '되돌리기', async () => { await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('z'); await ed.page.keyboard.up('Control'); await sleep(150); });
    const back = await propsOf(ed, pic);
    assert(back.horzOffset === 14977, `되돌리기로 제자리 (${back.horzOffset})`);
  }),

  defineTest('끌기: 끄는 중 화면 아래 가장자리에 머물면 자동으로 스크롤되어 다음 쪽에 놓을 수 있다', async ({ ed, fx }) => {
    await docWithLines(ed, 80);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 300 });
    await clickPicture(ed, pic);
    const band = await visibleBand(ed);
    await scrollPagePointTo(ed, 0, pic.y + pic.h / 2, band.top + 150);
    const a = await pageToClientNoScroll(ed, 0, pic.x + pic.w / 2, pic.y + pic.h / 2);
    const st0 = await inPage(ed, (ih) => ih.container.scrollTop);
    const { mouse } = ed.page;
    await mouse.move(a.x, a.y); await mouse.down();
    await mouse.move(a.x, band.bottom - 10, { steps: 8 });
    // 가장자리에 가만히 머문다 — 마우스가 움직이지 않아도 스크롤이 이어져야 한다. 다음 쪽 목표점이 화면 아래쪽에 들어오면 멈춘다.
    let target = null;
    for (let t = 0; t < 60; t++) {
      await sleep(100);
      target = await pageToClientNoScroll(ed, 1, pic.x + pic.w / 2, 200);
      if (target.y < band.bottom - 120) break;
    }
    const st1 = await inPage(ed, (ih) => ih.container.scrollTop);
    assert(st1 > st0 + 300, `자동 스크롤됨 (${st0} → ${st1})`);
    if (target.y > band.top + 50 && target.y < band.bottom - 50) {
      await mouse.move(a.x, target.y, { steps: 6 });
      await sleep(150);
      // 포인터가 가장자리를 벗어나는 동안에도 몇 프레임 더 스크롤됐을 수 있다 — 놓는 순간 포인터 아래 쪽 좌표를 다시 잰다
      const top1 = await pageToClientNoScroll(ed, 1, 0, 0);
      const zoom = await inPage(ed, (ih) => ih.viewportManager.getZoom());
      const expectY = (target.y - top1.y) / zoom;
      await act(ed, '다음 쪽에 놓기', async () => { await mouse.up(); await sleep(300); }, { wallBudget: 12000 });
      const after = await first(ed);
      assert(after.page === 1, `다음 쪽에 놓임 (page=${after.page})`);
      near(after.y + after.h / 2, expectY, 6, '놓은 자리 = 놓는 순간 포인터 아래');
    } else {
      await mouse.up();
      throw new Error(`다음 쪽 목표가 화면 밖 (${target.y}, 띠 ${band.top}..${band.bottom}) — 스크롤 양 확인 필요`);
    }
  }),
];
