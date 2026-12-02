// 저장 → 다시 열기, 그림 여러 개, 복사·붙여 넣기·지우기, 문서 탭 전환, 에이전트 도구로 넣기.
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  act, assert, clickPicture, defineTest, dialogOk, dialogSet, docWithLines, dragBy, exportTo, inPage,
  insertImageViaRibbon, listPictures, markDialog, near, openPropsDialogByContextMenu, pageToClient, press, propsOf, selectedRef,
  sleep, waitFor,
} from './lib.mjs';

const OUT = path.join(os.tmpdir(), 'doogle-e2e-picture-out');
const KEYS = ['width', 'height', 'horzOffset', 'vertOffset', 'textWrap', 'treatAsChar', 'horzRelTo', 'vertRelTo',
  'rotationAngle', 'horzFlip', 'outerMarginLeft', 'outerMarginTop', 'hasCaption', 'effect'];

async function setSomeProps(ed, pic) {
  await act(ed, '속성 창', () => openPropsDialogByContextMenu(ed, pic));
  await markDialog(ed);
  await dialogSet(ed, 'keepRatio', false);
  await dialogSet(ed, 'width', 45);
  await dialogSet(ed, 'height', 30);
  await dialogSet(ed, 'wrap-InFrontOfText', true);
  await dialogSet(ed, 'horzRel', 'Page');
  await dialogSet(ed, 'vertRel', 'Page');
  await dialogSet(ed, 'horzOffset', 20);
  await dialogSet(ed, 'vertOffset', 40);
  await dialogSet(ed, 'rotation', 15);
  await dialogSet(ed, 'horzFlip', true);
  await act(ed, '확인', () => dialogOk(ed));
}

const roundTrip = (fmt) => defineTest(`저장: ${fmt} 로 저장하고 다시 열어도 그림 속성이 그대로다`, async ({ ed, fx }) => {
  await docWithLines(ed, 4);
  const pic = await insertImageViaRibbon(ed, fx.jpg, { page: 0, x: 200, y: 260 });
  await clickPicture(ed, pic);
  await setSomeProps(ed, pic);
  const before = await propsOf(ed);
  const placedBefore = (await listPictures(ed))[0];
  await fs.mkdir(OUT, { recursive: true });
  const file = path.join(OUT, `roundtrip-${Date.now()}.${fmt}`);
  await act(ed, `${fmt} 내보내기`, () => exportTo(ed, file, fmt));
  await act(ed, '다시 열기', () => ed.openDocument(file), { wallBudget: 30000, budget: 3000 });
  await waitFor(async () => (await listPictures(ed)).length === 1, 15000, '다시 연 문서의 그림');
  const pics = await listPictures(ed);
  const after = await propsOf(ed, pics[0]);
  for (const k of KEYS) {
    if (typeof before[k] === 'number') near(after[k], before[k], 2, `${fmt} 다시 열기 ${k}`);
    else assert(JSON.stringify(after[k]) === JSON.stringify(before[k]), `${fmt} 다시 열기 ${k}: ${before[k]} → ${after[k]}`);
  }
  near(pics[0].x, placedBefore.x, 1.5, '그려지는 가로 위치');
  near(pics[0].y, placedBefore.y, 1.5, '그려지는 세로 위치');
  // 다시 연 문서에서도 고르고 옮긴다
  await act(ed, '다시 연 문서 그림 누르기', () => clickPicture(ed, pics[0]));
  assert((await selectedRef(ed))?.type === 'image', '골라짐');
  await act(ed, '다시 연 문서 끌기', () => dragBy(ed, { page: pics[0].page, x: pics[0].x + pics[0].w / 2, y: pics[0].y + pics[0].h / 2 }, 30, 20));
  const moved = await propsOf(ed);
  assert(moved.horzOffset !== after.horzOffset, '다시 연 문서에서 끌어 옮겨짐');
}, { timeoutMs: 300_000 });

export default [
  roundTrip('hwp'),
  roundTrip('hwpx'),

  defineTest('여러 개: 그림 셋을 넣고 하나씩 고르고 옮겨도 서로 섞이지 않는다', async ({ ed, fx }) => {
    await docWithLines(ed, 6);
    const a = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 120, y: 260 });
    const b = await insertImageViaRibbon(ed, fx.jpg, { page: 0, x: 420, y: 260 });
    const c = await insertImageViaRibbon(ed, fx.gif, { page: 0, x: 200, y: 520 });
    const pics = await listPictures(ed);
    assert(pics.length === 3, `그림 셋 (${pics.length})`);
    const propsBefore = await Promise.all(pics.map((p) => propsOf(ed, p)));
    // 가운데 것만 옮긴다
    const bNow = pics.find((p) => Math.abs(p.x - b.x) < 2 && Math.abs(p.y - b.y) < 2);
    assert(bNow, '두 번째 그림 찾음');
    await act(ed, '두 번째 누르기', () => clickPicture(ed, bNow));
    await act(ed, '두 번째 끌기', () => dragBy(ed, { page: 0, x: bNow.x + bNow.w / 2, y: bNow.y + bNow.h / 2 }, 0, 60));
    const after = await listPictures(ed);
    const propsAfter = await Promise.all(after.map((p) => propsOf(ed, p)));
    let movedCount = 0;
    for (let i = 0; i < 3; i++) {
      const j = propsAfter.findIndex((q, k) => after[k].ppi === pics[i].ppi && after[k].ci === pics[i].ci);
      if (propsAfter[j].vertOffset !== propsBefore[i].vertOffset) movedCount++;
    }
    assert(movedCount === 1, `하나만 옮겨짐 (${movedCount})`);
    // Shift 로 여러 개 고르고 함께 옮기기
    const now = await listPictures(ed);
    await clickPicture(ed, now[0]);
    const second = await pageToClient(ed, now[2].page, now[2].x + now[2].w / 2, now[2].y + now[2].h / 2);
    await ed.page.keyboard.down('Shift');
    await ed.page.mouse.click(second.x, second.y);
    await ed.page.keyboard.up('Shift');
    await sleep(150);
    const multi = await inPage(ed, (ih) => ih.cursor.getSelectedPictureRefs().length);
    assert(multi === 2, `Shift 로 둘 고름 (${multi})`);
    const before2 = await Promise.all(now.map((p) => propsOf(ed, p)));
    await act(ed, '여럿 함께 끌기', () => dragBy(ed, { page: now[0].page, x: now[0].x + now[0].w / 2, y: now[0].y + now[0].h / 2 }, 25, 0));
    const after2 = await Promise.all(now.map((p) => propsOf(ed, p)));
    const movedTwo = after2.filter((p, i) => p.horzOffset !== before2[i].horzOffset).length;
    assert(movedTwo === 2, `둘이 함께 옮겨짐 (${movedTwo})`);
    void a; void c;
  }),

  defineTest('복사·붙여 넣기·지우기: 고른 그림을 복사해 붙이고 지우고 되돌린다', async ({ ed, fx }) => {
    await docWithLines(ed, 4);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 260 });
    await clickPicture(ed, pic);
    await act(ed, '복사', () => press(ed, 'Control', 'c'));
    await act(ed, 'Esc', () => press(ed, 'Escape'));
    // 본문 끝으로 캐럿을 옮기고 붙인다
    await act(ed, 'Ctrl+End', () => press(ed, 'Control', 'End'));
    await act(ed, '붙여 넣기', async () => { await press(ed, 'Control', 'v'); await waitFor(async () => (await listPictures(ed)).length === 2, 8000, '붙인 그림'); });
    const two = await listPictures(ed);
    assert(two.length === 2, `그림 둘 (${two.length})`);
    const copy = two.find((p) => !(p.ppi === pic.ppi && p.ci === pic.ci)) ?? two[1];
    await act(ed, '복사본 누르기', () => clickPicture(ed, copy));
    assert((await selectedRef(ed))?.type === 'image', '복사본 골라짐');
    await act(ed, '복사본 끌기', () => dragBy(ed, { page: copy.page, x: copy.x + copy.w / 2, y: copy.y + copy.h / 2 }, 20, 20));
    await act(ed, '지우기', () => press(ed, 'Delete'));
    assert((await listPictures(ed)).length === 1, '지워서 하나');
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    assert((await listPictures(ed)).length === 2, '되돌리기로 둘');
    // 잘라 내기
    const again = await listPictures(ed);
    await clickPicture(ed, again[0]);
    await act(ed, '잘라 내기', async () => { await press(ed, 'Control', 'x'); await sleep(300); });
    assert((await listPictures(ed)).length === 1, '잘라 내서 하나');
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    assert((await listPictures(ed)).length === 2, '되돌리기로 둘');
  }),

  defineTest('문서 탭: 탭을 바꿨다 돌아와도 그림을 고르고 옮기고 속성을 바꾼다', async ({ ed, fx }) => {
    await docWithLines(ed, 4);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 260 });
    await clickPicture(ed, pic);
    // 새 탭(새 문서) 열기 — 탭 줄의 + 단추
    const plus = await ed.page.$('.dg-doctab-action[aria-label="새 문서"]');
    assert(plus, '탭 줄의 새 문서 단추');
    await plus.click();
    await waitFor(async () => (await inPage(ed, () => window.__docHub.sessions.length)) >= 2, 10000, '두 번째 탭');
    await sleep(800);
    // 첫 탭으로 돌아간다
    const labels = await ed.page.$$('.dg-doctab-label');
    assert(labels.length >= 2, `탭 둘 (${labels.length})`);
    await labels[0].click();
    await waitFor(async () => (await inPage(ed, () => window.__docHub.focused === window.__docHub.sessions[0])), 5000, '첫 탭으로');
    await sleep(400);
    const now = (await listPictures(ed))[0];
    assert(now, '첫 탭 그림');
    await act(ed, '탭 전환 뒤 누르기', () => clickPicture(ed, now));
    assert((await selectedRef(ed))?.type === 'image', '골라짐');
    const p0 = await propsOf(ed);
    await act(ed, '탭 전환 뒤 끌기', () => dragBy(ed, { page: now.page, x: now.x + now.w / 2, y: now.y + now.h / 2 }, 30, 0));
    const p1 = await propsOf(ed);
    near(p1.horzOffset - p0.horzOffset, 30 * 75, 2 * 75, '탭 전환 뒤 끌기');
    await act(ed, '속성 창', async () => openPropsDialogByContextMenu(ed, (await listPictures(ed))[0]));
    await markDialog(ed);
    await dialogSet(ed, 'wrap-BehindText', true);
    await act(ed, '확인', () => dialogOk(ed));
    assert((await propsOf(ed)).textWrap === 'BehindText', '탭 전환 뒤 속성 적용');
  }),

  defineTest('에이전트: insert_image 도구로 넣은 그림을 고르고 옮기고 되돌린다', async ({ ed, fx }) => {
    await docWithLines(ed, 4);
    const b64 = (await fs.readFile(fx.png)).toString('base64');
    const r = await act(ed, 'insert_image', () => ed.page.evaluate(async (data) => {
      const rt = window.__doogleRuntime;
      const ctx = { origin: 'sidebar', threadId: 'e2e', mode: 'full' };
      const info = await rt.executeTool('get_document_info', {}, ctx);
      return rt.executeTool('insert_image', {
        expectedRevision: info?.result?.revision, paraIdx: 2, charOffset: 0, imageBase64: data, extension: 'png',
        naturalWidthPx: 240, naturalHeightPx: 160, positionMode: 'floating', wrap: 'square', xMm: 20, yMm: 5,
      }, ctx);
    }, b64));
    assert(r?.ok, `insert_image 성공 (${JSON.stringify(r?.error ?? r).slice(0, 300)})`);
    await waitFor(async () => (await listPictures(ed)).length === 1, 8000, '에이전트가 넣은 그림');
    const pic = (await listPictures(ed))[0];
    await act(ed, '누르기', () => clickPicture(ed, pic));
    assert((await selectedRef(ed))?.type === 'image', '골라짐');
    const p0 = await propsOf(ed);
    await act(ed, '끌기', () => dragBy(ed, { page: pic.page, x: pic.x + pic.w / 2, y: pic.y + pic.h / 2 }, 30, 20));
    const p1 = await propsOf(ed);
    assert(p1.horzOffset !== p0.horzOffset, '에이전트 그림도 끌어 옮겨짐');
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    const p2 = await propsOf(ed, pic);
    assert(p2.horzOffset === p0.horzOffset, '되돌리기로 제자리');
  }),
];
