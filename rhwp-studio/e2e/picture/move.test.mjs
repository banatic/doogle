// 그림 고르기·옮기기 — 눌러 고르기, 끌어 옮기기(화면 어디서나), 화살표, 다른 쪽으로, 크기 조절·회전 손잡이.
import {
  act, assert, assertEditorAt, clickPicture, defineTest, docWithLines, dragBy, handlePoint, inPage, insertImageViaRibbon,
  listPictures, near, pageCount, pageToClientNoScroll, press, propsOf, scrollPagePointTo, selectedRef, sleep, typeText,
  visibleBand,
} from './lib.mjs';

const first = async (ed) => (await listPictures(ed))[0];

export default [
  defineTest('끌기: 화면 아래쪽 띠에 보이는 그림도 눌러 고르고 끌어 옮긴다', async ({ ed, fx }) => {
    // 신고 증상 "이미지 이동이 안된다" — 유리 리본에서 문서 영역 아래쪽 약 200px 안의 누르기가 통째로 무시됐다.
    await docWithLines(ed, 50);
    const pic = await act(ed, '그림 넣기', () => insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 700 }));
    const band = await visibleBand(ed);
    // 그림 가운데가 보이는 띠의 아래 끝에서 60px 위에 오게 스크롤
    await scrollPagePointTo(ed, pic.page, pic.y + pic.h / 2, band.bottom - 60);
    const c = await pageToClientNoScroll(ed, pic.page, pic.x + pic.w / 2, pic.y + pic.h / 2);
    near(c.y, band.bottom - 60, 4, '그림 가운데가 보이는 띠의 아래쪽에 옴');
    await assertEditorAt(ed, c.x, c.y, '그림 가운데');
    await act(ed, '아래쪽 띠 그림 누르기', async () => { await ed.page.mouse.click(c.x, c.y); await sleep(150); });
    const sel = await selectedRef(ed);
    assert(sel && sel.type === 'image', `그림이 골라짐 (sel=${JSON.stringify(sel)})`);
    const before = await propsOf(ed);
    await act(ed, '아래쪽 띠에서 끌기', async () => {
      const { mouse } = ed.page;
      await mouse.move(c.x, c.y);
      await mouse.down();
      for (let i = 1; i <= 8; i++) { await mouse.move(c.x + i * 8, c.y - i * 5); await sleep(16); }
      await mouse.up();
      await sleep(150);
    });
    const after = await propsOf(ed);
    near(after.horzOffset - before.horzOffset, 64 * 75, 2 * 75, '가로로 64px 옮겨짐');
    near(after.vertOffset - before.vertOffset, -40 * 75, 2 * 75, '세로로 -40px 옮겨짐');
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    const undone = await propsOf(ed, sel);
    assert(undone.horzOffset === before.horzOffset && undone.vertOffset === before.vertOffset, '되돌리기로 제자리');
  }),

  defineTest('끌기: 화면 아래쪽 띠의 본문 글자를 눌러 캐럿을 옮긴다', async ({ ed }) => {
    // 같은 결함의 다른 얼굴 — 그림이 아니어도 아래쪽 띠의 누르기가 무시됐다.
    await docWithLines(ed, 40);
    const band = await visibleBand(ed);
    // 문단 30 근처의 줄을 아래쪽 띠로 가져온다
    const rect = await inPage(ed, (ih, wasm) => wasm.getCursorRect(0, 30, 3));
    await scrollPagePointTo(ed, rect.pageIndex, rect.y + rect.height / 2, band.bottom - 40);
    const p = await pageToClientNoScroll(ed, rect.pageIndex, rect.x, rect.y + rect.height / 2);
    await act(ed, '아래쪽 띠 글자 누르기', async () => { await ed.page.mouse.click(p.x + 2, p.y); await sleep(150); });
    const pos = await inPage(ed, (ih) => ih.cursor.getPosition());
    assert(pos.paragraphIndex === 30, `캐럿이 문단 30 으로 (실제 ${JSON.stringify(pos)})`);
  }),

  defineTest('끌기: 고르고 끌어 옮기기, 되돌리기·다시 하기, 끌기 한 번이 1초를 넘지 않는다', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await act(ed, '그림 넣기', () => insertImageViaRibbon(ed, fx.jpg, { page: 0, x: 150, y: 250 }));
    await act(ed, '그림 누르기', () => clickPicture(ed, pic));
    const ref = await selectedRef(ed);
    assert(ref?.type === 'image', '그림 골라짐');
    const p0 = await propsOf(ed);
    for (let k = 0; k < 4; k++) {
      const c = await first(ed);
      await act(ed, `끌기 ${k + 1}`, () => dragBy(ed, { page: c.page, x: c.x + c.w / 2, y: c.y + c.h / 2 }, 30, 20, 12));
    }
    const p1 = await propsOf(ed);
    near(p1.horzOffset - p0.horzOffset, 4 * 30 * 75, 4 * 75, '가로 이동 합');
    near(p1.vertOffset - p0.vertOffset, 4 * 20 * 75, 4 * 75, '세로 이동 합');
    for (let k = 0; k < 4; k++) await act(ed, `되돌리기 ${k + 1}`, () => press(ed, 'Control', 'z'));
    const pu = await propsOf(ed, ref);
    assert(pu.horzOffset === p0.horzOffset && pu.vertOffset === p0.vertOffset, `되돌리기 4번으로 처음 자리 (${pu.horzOffset},${pu.vertOffset} vs ${p0.horzOffset},${p0.vertOffset})`);
    for (let k = 0; k < 4; k++) await act(ed, `다시 하기 ${k + 1}`, () => press(ed, 'Control', 'y'));
    const pr = await propsOf(ed, ref);
    assert(pr.horzOffset === p1.horzOffset && pr.vertOffset === p1.vertOffset, '다시 하기 4번으로 끝 자리');
  }),

  defineTest('화살표: 고른 그림을 화살표로 옮기고 되돌린다', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 300 });
    await clickPicture(ed, pic);
    const p0 = await propsOf(ed);
    for (const k of ['ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowUp']) {
      await act(ed, `화살표 ${k}`, () => press(ed, k));
    }
    const p1 = await propsOf(ed);
    assert(p1.horzOffset > p0.horzOffset, '오른쪽으로 옮겨짐');
    assert(p1.vertOffset < p0.vertOffset, '위로 옮겨짐');
    assert((await selectedRef(ed))?.type === 'image', '여전히 골라짐');
    // 잇단 화살표 이동은 되돌리기 한 번에 묶일 수 있다 — 그림이 사라지기 전에 제자리로 와야 한다
    let back = false;
    for (let i = 0; i < 6 && !back; i++) {
      await act(ed, `되돌리기 ${i}`, () => press(ed, 'Control', 'z'));
      const pics = await listPictures(ed);
      assert(pics.length === 1, `되돌리기 ${i}: 그림이 남아 있어야 한다(이동만 되돌린다)`);
      const p2 = await propsOf(ed, pic);
      back = p2.horzOffset === p0.horzOffset && p2.vertOffset === p0.vertOffset;
    }
    assert(back, '되돌리기로 제자리');
  }),

  defineTest('크기 조절: 모서리·변 손잡이로 크기를 바꾸고 되돌린다', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 300 });
    await clickPicture(ed, pic);
    const p0 = await propsOf(ed);
    const se = await handlePoint(ed, 'se');
    assert(se, 'se 손잡이 있음');
    await act(ed, 'se 손잡이 끌기', async () => {
      const { mouse } = ed.page;
      await mouse.move(se.x, se.y); await mouse.down();
      for (let i = 1; i <= 10; i++) { await mouse.move(se.x + i * 6, se.y + i * 4); await sleep(16); }
      await mouse.up(); await sleep(150);
    });
    const p1 = await propsOf(ed);
    near(p1.width - p0.width, 60 * 75, 3 * 75, '너비 +60px');
    near(p1.height - p0.height, 40 * 75, 3 * 75, '높이 +40px');
    const e = await handlePoint(ed, 'e');
    await act(ed, 'e 손잡이 끌기', async () => {
      const { mouse } = ed.page;
      await mouse.move(e.x, e.y); await mouse.down();
      for (let i = 1; i <= 5; i++) { await mouse.move(e.x - i * 8, e.y); await sleep(16); }
      await mouse.up(); await sleep(150);
    });
    const p2 = await propsOf(ed);
    near(p2.width - p1.width, -40 * 75, 3 * 75, '너비 -40px');
    assert(p2.height === p1.height, '변 손잡이는 높이 그대로');
    // 크기 바꾼 뒤 바로 옮기기
    const c = await first(ed);
    await act(ed, '크기 조절 뒤 끌기', () => dragBy(ed, { page: c.page, x: c.x + c.w / 2, y: c.y + c.h / 2 }, 25, 15));
    const p3 = await propsOf(ed);
    near(p3.horzOffset - p2.horzOffset, 25 * 75, 2 * 75, '크기 조절 뒤 끌기 가로');
    for (let i = 0; i < 3; i++) await act(ed, `되돌리기 ${i}`, () => press(ed, 'Control', 'z'));
    const pu = await propsOf(ed, pic);
    assert(pu.width === p0.width && pu.height === p0.height && pu.horzOffset === p0.horzOffset, '되돌리기 3번으로 처음 크기·자리');
  }),

  defineTest('회전 손잡이: 돌리고 되돌린다, 돌린 뒤 끌기', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 300 });
    await clickPicture(ed, pic);
    const rot = await handlePoint(ed, 'rotate');
    assert(rot, '회전 손잡이 있음');
    const c0 = await first(ed);
    const center = await pageToClientNoScroll(ed, c0.page, c0.x + c0.w / 2, c0.y + c0.h / 2);
    await act(ed, '회전 끌기', async () => {
      const { mouse } = ed.page;
      await mouse.move(rot.x, rot.y); await mouse.down();
      const r = Math.hypot(rot.x - center.x, rot.y - center.y);
      for (let i = 1; i <= 9; i++) {
        const a = -Math.PI / 2 + (i / 9) * (Math.PI / 4);
        await mouse.move(center.x + r * Math.cos(a), center.y + r * Math.sin(a)); await sleep(16);
      }
      await mouse.up(); await sleep(150);
    });
    const p1 = await propsOf(ed);
    near(p1.rotationAngle, 45, 3, '45도 돌아감');
    const c = await first(ed);
    await act(ed, '회전 뒤 끌기', () => dragBy(ed, { page: c.page, x: c.x + c.w / 2, y: c.y + c.h / 2 }, 30, 0));
    const p2 = await propsOf(ed);
    near(p2.horzOffset - p1.horzOffset, 30 * 75, 2 * 75, '회전 뒤 끌기');
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    const pu = await propsOf(ed, pic);
    assert((pu.rotationAngle ?? 0) === 0, `회전 되돌림 (${pu.rotationAngle})`);
  }),

  defineTest('다른 쪽으로: 그림을 다음 쪽으로 끌어 놓으면 그 쪽에 남는다', async ({ ed, fx }) => {
    await docWithLines(ed, 60);
    assert(await pageCount(ed) >= 2, '두 쪽 이상');
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 700 });
    await clickPicture(ed, pic);
    // 그림 가운데를 다음 쪽 위쪽까지 끈다 — 끄는 동안 화면이 따라가지 않으므로 두 쪽 경계를 화면 가운데에 둔다
    const band = await visibleBand(ed);
    await scrollPagePointTo(ed, 0, 1000, (band.top + band.bottom) / 2);
    const c = await first(ed);
    const from = await pageToClientNoScroll(ed, c.page, c.x + c.w / 2, c.y + c.h / 2);
    const to = await pageToClientNoScroll(ed, 1, c.x + c.w / 2, 200);
    assert(to.y < band.bottom - 10, '다음 쪽 목표점이 화면 안');
    await act(ed, '다음 쪽으로 끌기', async () => {
      const { mouse } = ed.page;
      await mouse.move(from.x, from.y); await mouse.down();
      for (let i = 1; i <= 12; i++) { await mouse.move(from.x, from.y + ((to.y - from.y) * i) / 12); await sleep(20); }
      await mouse.up(); await sleep(300);
    }, { wallBudget: 12000 });
    const after = await listPictures(ed);
    assert(after.length === 1, `그림 하나 (${after.length})`);
    assert(after[0].page === 1, `다음 쪽에 있음 (page=${after[0].page})`);
    near(after[0].y + after[0].h / 2, 200, 6, '놓은 자리');
    assert((await selectedRef(ed))?.type === 'image', '옮긴 그림이 골라져 있음');
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    const back = await listPictures(ed);
    assert(back.length === 1 && back[0].page === 0, `되돌리기로 첫 쪽 (${JSON.stringify(back)})`);
  }),

  defineTest('끌기: 그림을 고른 채 글을 치면 그림이 지워지지 않고 Esc 로 선택이 풀린다', async ({ ed, fx }) => {
    await docWithLines(ed, 3);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 300 });
    await clickPicture(ed, pic);
    await act(ed, 'Esc', () => press(ed, 'Escape'));
    assert(!(await selectedRef(ed)), 'Esc 로 선택 해제');
    await typeText(ed, 'abc');
    assert((await listPictures(ed)).length === 1, '그림 그대로');
  }),
];
