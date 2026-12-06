// 그림 넣기 — 리본(파일 고르기), 붙여 넣기, 끌어다 놓기. 형식(png/jpg/gif/bmp/webp), 아주 큰 그림, 세로로 긴 그림.
// 넣는 자리: 본문, 표 칸, 글상자, 머리말.
import {
  act, assert, clickPicture, defineTest, dialogOk, dialogSet, docWithLines, dragBy, dropFile, inPage,
  insertImageViaRibbon, listPictures, markDialog, near, openPropsDialogByContextMenu, pageToClient, pasteImage, press,
  propsOf, selectedRef, sleep, waitFor,
} from './lib.mjs';

export default [
  ...['png', 'jpg', 'gif', 'bmp', 'webp'].map((fmt) => defineTest(`넣기: 리본으로 ${fmt} 그림을 넣고 고르고 끈다`, async ({ ed, fx }) => {
    await docWithLines(ed, 4);
    const pic = await act(ed, `${fmt} 넣기`, () => insertImageViaRibbon(ed, fx[fmt], { page: 0, x: 180, y: 260 }));
    assert(pic.w > 20 && pic.h > 20, `그림 크기 (${pic.w}x${pic.h})`);
    const p = await propsOf(ed, pic);
    assert(p.originalWidth > 0, `원본 크기 기록 (${p.originalWidth})`);
    await act(ed, '누르기', () => clickPicture(ed, pic));
    assert((await selectedRef(ed))?.type === 'image', '골라짐');
    await act(ed, '끌기', () => dragBy(ed, { page: pic.page, x: pic.x + pic.w / 2, y: pic.y + pic.h / 2 }, 40, 30));
    const q = (await listPictures(ed))[0];
    near(q.x - pic.x, 40, 3, '끌어 옮겨짐');
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    await act(ed, '되돌리기(넣기)', () => press(ed, 'Control', 'z'));
    assert((await listPictures(ed)).length === 0, '되돌리기로 넣기 취소');
    await act(ed, '다시 하기', () => press(ed, 'Control', 'y'));
    assert((await listPictures(ed)).length === 1, '다시 하기로 그림 돌아옴');
  })),

  defineTest('넣기: 끌어 사각형을 그려 그 크기로 넣는다', async ({ ed, fx }) => {
    await docWithLines(ed, 4);
    const pic = await act(ed, '사각형 그려 넣기', () => insertImageViaRibbon(ed, fx.jpg, { page: 0, x: 150, y: 250 }, { x: 350, y: 400 }));
    near(pic.w, 200, 3, '너비 200px');
    near(pic.h, 150, 3, '높이 150px');
    near(pic.x, 150, 3, '왼쪽 = 누른 자리');
    near(pic.y, 250, 3, '위쪽 = 누른 자리');
  }),

  defineTest('넣기: 아주 큰 jpg(6000×4000) — 멈추지 않고 넣고, 옮기고, 속성 바꾸고, 되돌린다', async ({ ed, fx }) => {
    await docWithLines(ed, 4);
    const pic = await act(ed, '큰 jpg 넣기', () => insertImageViaRibbon(ed, fx.hugeJpg, { page: 0, x: 150, y: 250 }), { budget: 3000, wallBudget: 30000 });
    const pg = await inPage(ed, (ih, wasm) => wasm.getPageDef(0));
    const colW = (pg.width - pg.marginLeft - pg.marginRight) / 75;
    assert(pic.w <= colW + 1, `단 폭에 맞춰 줄임 (${pic.w} <= ${colW})`);
    await act(ed, '누르기', () => clickPicture(ed, pic), { budget: 1500 });
    for (let i = 0; i < 3; i++) {
      const c = (await listPictures(ed))[0];
      await act(ed, `큰 그림 끌기 ${i}`, () => dragBy(ed, { page: c.page, x: c.x + c.w / 2, y: c.y + c.h / 2 }, 20, 10), { budget: 1000 });
    }
    await act(ed, '화살표', () => press(ed, 'ArrowDown'), { budget: 1000 });
    // 속성 바꾸기(스냅샷 되돌리기 기록) — 큰 그림 문서에서도 멈추지 않아야 한다
    for (const [k, v] of [['wrap-InFrontOfText', true], ['treatAsChar', true], ['treatAsChar', false], ['rotation', 20]]) {
      await act(ed, `속성 창 — ${k}`, async () => openPropsDialogByContextMenu(ed, (await listPictures(ed))[0]), { budget: 1500 });
      await markDialog(ed);
      await dialogSet(ed, k, v);
      await act(ed, `확인 — ${k}`, () => dialogOk(ed), { budget: 2000 });
      const c = (await listPictures(ed))[0];
      await act(ed, `속성 뒤 누르기 — ${k}`, () => clickPicture(ed, c), { budget: 1000 });
      if (k !== 'treatAsChar' || v === false) {
        await act(ed, `속성 뒤 끌기 — ${k}`, () => dragBy(ed, { page: c.page, x: c.x + c.w / 2, y: c.y + c.h / 2 }, 15, 10), { budget: 1000 });
      }
    }
    for (let i = 0; i < 12; i++) await act(ed, `되돌리기 ${i}`, () => press(ed, 'Control', 'z'), { budget: 2000 });
  }, { timeoutMs: 300_000 }),

  defineTest('넣기: 아주 큰 png(6000×4000) 를 눌러서 넣는다', async ({ ed, fx }) => {
    await docWithLines(ed, 2);
    const pic = await act(ed, '큰 png 넣기', () => insertImageViaRibbon(ed, fx.hugePng, { page: 0, x: 120, y: 200 }), { budget: 3000, wallBudget: 30000 });
    assert(pic.w > 100, '넣어짐');
    await act(ed, '누르기', () => clickPicture(ed, pic), { budget: 1500 });
    assert((await selectedRef(ed))?.type === 'image', '골라짐');
  }, { timeoutMs: 300_000 }),

  defineTest('넣기: 세로로 아주 긴 그림(400×4000)을 눌러 넣어도 쪽 높이를 넘지 않는다', async ({ ed, fx }) => {
    await docWithLines(ed, 2);
    const pic = await act(ed, '긴 그림 넣기', () => insertImageViaRibbon(ed, fx.tallPng, { page: 0, x: 150, y: 150 }), { budget: 2000, wallBudget: 20000 });
    const pg = await inPage(ed, (ih, wasm) => wasm.getPageDef(0));
    const bodyH = (pg.height - pg.marginTop - pg.marginBottom) / 75;
    assert(pic.h <= bodyH + 1, `본문 높이 안 (${pic.h} <= ${bodyH})`);
    await act(ed, '누르기', () => clickPicture(ed, pic));
    assert((await selectedRef(ed))?.type === 'image', '골라짐');
  }),

  defineTest('넣기: 클립보드 붙여 넣기(png) — 그림이 들어가고 되돌린다', async ({ ed, fx }) => {
    await docWithLines(ed, 3);
    await act(ed, '붙여 넣기', async () => { await pasteImage(ed, fx.png, 'image/png'); await waitFor(async () => (await listPictures(ed)).length === 1, 10000, '붙인 그림'); });
    const pic = (await listPictures(ed))[0];
    await act(ed, '누르기', () => clickPicture(ed, pic));
    assert((await selectedRef(ed))?.type === 'image', '골라짐');
    await act(ed, 'Esc', () => press(ed, 'Escape'));
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    assert((await listPictures(ed)).length === 0, '되돌리기로 붙여 넣기 취소');
  }),

  defineTest('넣기: 세로로 긴 그림을 붙여 넣어도 쪽 높이를 넘지 않는다', async ({ ed, fx }) => {
    await docWithLines(ed, 2);
    await act(ed, '긴 그림 붙여 넣기', async () => { await pasteImage(ed, fx.tallPng, 'image/png'); await waitFor(async () => (await listPictures(ed)).length === 1, 10000, '붙인 그림'); });
    const pic = (await listPictures(ed))[0];
    const pg = await inPage(ed, (ih, wasm) => wasm.getPageDef(0));
    const bodyH = (pg.height - pg.marginTop - pg.marginBottom) / 75;
    assert(pic.h <= bodyH + 1, `본문 높이 안 (${pic.h} <= ${bodyH})`);
  }),

  defineTest('넣기: 큰 jpg 붙여 넣기 — 멈추지 않는다', async ({ ed, fx }) => {
    await docWithLines(ed, 3);
    await act(ed, '큰 그림 붙여 넣기', async () => { await pasteImage(ed, fx.hugeJpg, 'image/jpeg'); await waitFor(async () => (await listPictures(ed)).length === 1, 30000, '붙인 그림'); }, { budget: 3000, wallBudget: 40000 });
    const pic = (await listPictures(ed))[0];
    await act(ed, '누르기', () => clickPicture(ed, pic), { budget: 1500 });
  }, { timeoutMs: 300_000 }),

  defineTest('넣기: 파일을 끌어다 놓으면 확인 뒤 그 자리에 글자처럼 들어간다', async ({ ed, fx }) => {
    await docWithLines(ed, 3);
    const at = await pageToClient(ed, 0, 200, 140);
    await dropFile(ed, fx.png, 'image/png', at.x, at.y);
    const ok = await ed.page.waitForSelector('.modal-overlay .dialog-btn-primary', { visible: true, timeout: 5000 });
    await act(ed, '놓기 확인', async () => { await ok.click(); await waitFor(async () => (await listPictures(ed)).length === 1, 10000, '놓은 그림'); });
    const pic = (await listPictures(ed))[0];
    const p = await propsOf(ed, pic);
    assert(p.treatAsChar === true, '글자처럼 취급');
    await act(ed, '누르기', () => clickPicture(ed, pic));
    assert((await selectedRef(ed))?.type === 'image', '골라짐');
    await act(ed, '되돌리기', async () => { await press(ed, 'Escape'); await press(ed, 'Control', 'z'); });
    assert((await listPictures(ed)).length === 0, '되돌리기로 취소');
  }),

  defineTest('넣기: 머리말 편집 중에 리본으로 넣은 그림은 머리말에 들어간다', async ({ ed, fx }) => {
    await docWithLines(ed, 3);
    // 머리말 자리(쪽 위 여백)를 두 번 눌러 머리말 편집으로 들어간다
    const pd = await inPage(ed, (ih, wasm) => wasm.getPageDef(0));
    const hy = (pd.marginTop + pd.marginHeader / 2) / 75;
    const hp = await pageToClient(ed, 0, 300, hy);
    await act(ed, '머리말 두 번 누르기', async () => { await ed.page.mouse.click(hp.x, hp.y, { count: 2 }); await sleep(300); });
    const inHf = await inPage(ed, (ih) => ih.cursor.isInHeaderFooter());
    assert(inHf, '머리말 편집 모드');
    const before = await listPictures(ed);
    await act(ed, '머리말에 넣기', async () => {
      const { pickImageFromRibbon } = await import('./lib.mjs');
      await pickImageFromRibbon(ed, fx.png);
      const p = await pageToClient(ed, 0, 200, hy);
      await ed.page.mouse.click(p.x, p.y);
      await waitFor(async () => (await listPictures(ed)).length > before.length, 10000, '그림 생김');
    });
    const pics = await listPictures(ed);
    const pic = pics.find((p) => p.headerFooter);
    assert(pic, `머리말 그림이어야 한다 (${JSON.stringify(pics)})`);
    // [doogle] 누른 자리가 그림 왼쪽 위 — 머리말 틀 원점을 빼지 않으면 쪽 여백만큼 오른쪽 아래로 밀렸다
    assert(Math.abs(pic.x - 200) <= 3 && Math.abs(pic.y - hy) <= 3, `머리말 그림이 누른 자리(200,${hy.toFixed(1)})에 있어야 한다: ${JSON.stringify(pic)}`);
    assert(await inPage(ed, (ih) => ih.cursor.isInHeaderFooter()), '넣은 뒤에도 머리말 편집 모드');
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    assert((await listPictures(ed)).length === before.length, '되돌리기로 머리말 그림 취소');
    await act(ed, '다시 하기', () => press(ed, 'Control', 'y'));
    assert((await listPictures(ed)).some((p) => p.headerFooter), '다시 하기로 머리말 그림 돌아옴');
  }),

  defineTest('넣기: 글상자 안을 눌러 넣은 그림은 글상자 안에 들어가고 고를 수 있다', async ({ ed, fx }) => {
    await docWithLines(ed, 3);
    // 리본 [글상자] → 끌어 그리기
    const { openRibbonTab } = await import('./lib.mjs');
    await openRibbonTab(ed, 'insert');
    await ed.page.click('#dg-rpanel-insert [data-cmd="insert:textbox"]');
    await sleep(200);
    const a = await pageToClient(ed, 0, 150, 300);
    const b = await pageToClient(ed, 0, 550, 600);
    await act(ed, '글상자 그리기', async () => {
      await ed.page.mouse.move(a.x, a.y); await ed.page.mouse.down();
      await ed.page.mouse.move(b.x, b.y, { steps: 6 }); await ed.page.mouse.up(); await sleep(300);
    });
    await press(ed, 'Escape');
    const box = await inPage(ed, (ih, wasm) => wasm.getPageControlLayout(0).controls.find((c) => c.type === 'shape'));
    assert(box, '글상자 생김');
    const pic = await act(ed, '글상자 안에 넣기', () => insertImageViaRibbon(ed, fx.png, { page: 0, x: box.x + 30, y: box.y + 30 }));
    assert(Array.isArray(pic.cellPath) && pic.cellPath.length > 0, `글상자 안 그림 (cellPath=${JSON.stringify(pic.cellPath)})`);
    assert(pic.x >= box.x - 1 && pic.y >= box.y - 1, '글상자 안쪽에 그려짐');
    await act(ed, '누르기', () => clickPicture(ed, pic));
    assert((await selectedRef(ed))?.type === 'image', '글상자 안 그림 골라짐');
    await act(ed, '속성 창', () => openPropsDialogByContextMenu(ed, pic));
    await markDialog(ed);
    await dialogSet(ed, 'width', 25);
    await act(ed, '확인', () => dialogOk(ed));
    near((await propsOf(ed)).width, Math.round(25 * 7200 / 25.4), 40, '글상자 그림 너비 25mm');
  }),

  defineTest('넣기: 표 칸 안에 그림을 넣고 고르고 속성 창을 연다', async ({ ed, fx }) => {
    await docWithLines(ed, 1);
    // 표 2×2 를 엔진으로 준비한다(표 만들기 흐름은 표 영역 시험이 덮는다)
    await inPage(ed, (ih, wasm) => {
      const pos = ih.cursor.getPosition();
      ih.executeOperation({ kind: 'snapshot', operationType: 'e2eTable', operation: (w) => { w.createTable(pos.sectionIndex, pos.paragraphIndex, pos.charOffset, 2, 2); return pos; } });
    });
    await sleep(300);
    const cell = await inPage(ed, (ih, wasm) => {
      for (const c of wasm.getPageControlLayout(0).controls) if (c.type === 'table') return c;
      return null;
    });
    assert(cell, '표가 생김');
    const pic = await act(ed, '표 칸에 넣기', () => insertImageViaRibbon(ed, fx.png, { page: 0, x: cell.x + 20, y: cell.y + 8 }));
    // 표 칸을 눌러 넣으면 #1151 설계대로 표 밖 본문 문단에 떠 있는 그림으로 들어간다(한컴은 칸 안에 넣는다 — 설계 판단 사항).
    near(pic.x, cell.x + 20, 3, '누른 자리에 그려짐(가로)');
    near(pic.y, cell.y + 8, 3, '누른 자리에 그려짐(세로)');
    await act(ed, '누르기', () => clickPicture(ed, pic));
    const sel = await selectedRef(ed);
    assert(sel?.type === 'image', '골라짐');
    await act(ed, '속성 창', () => openPropsDialogByContextMenu(ed, pic));
    await markDialog(ed);
    await dialogSet(ed, 'width', 20);
    await act(ed, '확인', () => dialogOk(ed));
    const p = await propsOf(ed);
    near(p.width, Math.round(20 * 7200 / 25.4), 40, '표 칸 그림 너비 20mm');
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
  }),
];
