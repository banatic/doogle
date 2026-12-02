// 개체 속성 창 — 항목마다 바꾸고, 바꾼 직후 다시 옮기기·크기 조절·속성 창 다시 열기를 되풀이한다(신고 증상의 핵심).
import {
  act, assert, assertEditorAt, bringIntoView, clickPicture, defineTest, dialogCancel, dialogGet, dialogOk, dialogOpen, dialogSet, dialogTab,
  docWithLines, dragBy, editorHasFocus, handlePoint, insertImageViaRibbon, listPictures, markDialog, near,
  openPropsDialogByContextMenu, openPropsDialogByDblClick, press, propsOf, selectedRef, sleep,
} from './lib.mjs';

const first = async (ed) => (await listPictures(ed))[0];

async function openProps(ed, label = '속성 창 열기') {
  await act(ed, label, async () => openPropsDialogByContextMenu(ed, await first(ed)));
  await markDialog(ed);
}

async function applyProps(ed, label, changes, tab) {
  await openProps(ed, `속성 창 열기 — ${label}`);
  if (tab) await dialogTab(ed, tab);
  for (const [k, v] of Object.entries(changes)) await dialogSet(ed, k, v);
  await act(ed, `확인 — ${label}`, () => dialogOk(ed));
  assert(!(await dialogOpen(ed)), `속성 창 닫힘 — ${label}`);
  const sel = await selectedRef(ed);
  assert(sel?.type === 'image', `확인 뒤에도 그림이 골라져 있음 — ${label} (${JSON.stringify(sel)})`);
  return propsOf(ed);
}

/** 지금 그림을 끌어 보고 실제로 움직였는지 본다(글자처럼 취급이면 움직이지 않아야 한다). */
async function dragAndCheck(ed, label, { expectMove = true } = {}) {
  const before = await propsOf(ed);
  const c = await first(ed);
  await act(ed, `끌기 — ${label}`, () => dragBy(ed, { page: c.page, x: c.x + c.w / 2, y: c.y + c.h / 2 }, 36, 24, 10));
  const after = await propsOf(ed);
  if (expectMove) {
    const moved = after.horzOffset !== before.horzOffset || after.vertOffset !== before.vertOffset;
    assert(moved, `끌어서 옮겨짐 — ${label} (전 ${before.horzOffset},${before.vertOffset} 뒤 ${after.horzOffset},${after.vertOffset})`);
    const c2 = await first(ed);
    near(c2.x - c.x, 36, 3, `화면에서 가로로 따라옴 — ${label}`);
  }
  return after;
}

async function arrowAndCheck(ed, label) {
  const before = await first(ed);
  await act(ed, `화살표 — ${label}`, () => press(ed, 'ArrowRight'));
  const after = await first(ed);
  assert(after.x > before.x + 1, `화살표 → 로 오른쪽으로 옮겨짐 — ${label} (${before.x} → ${after.x})`);
}

async function resizeAndCheck(ed, label) {
  const before = await propsOf(ed);
  await bringIntoView(ed, await first(ed));
  before.__box = await first(ed);
  const se = await handlePoint(ed, 'se');
  assert(se, `손잡이 있음 — ${label}`);
  await assertEditorAt(ed, se.x, se.y, `se 손잡이 — ${label}`);
  await act(ed, `크기 조절 — ${label}`, async () => {
    const { mouse } = ed.page;
    await mouse.move(se.x, se.y); await mouse.down();
    for (let i = 1; i <= 6; i++) { await mouse.move(se.x + i * 5, se.y + i * 5); await sleep(16); }
    await mouse.up(); await sleep(150);
  });
  const after = await propsOf(ed);
  assert(after.width > before.width, `크기 조절됨 — ${label} (${before.width} → ${after.width})`);
  if (!after.treatAsChar && !after.rotationAngle) {
    // 오른쪽 아래 손잡이를 끌면 왼쪽 위 모서리는 제자리(정렬이 가운데·오른쪽이어도)
    const b = before.__box, a = (await listPictures(ed))[0];
    if (b) { near(a.x, b.x, 2, `왼쪽 끝 제자리 — ${label}`); near(a.y, b.y, 2, `위쪽 끝 제자리 — ${label}`); }
  }
}

export default [
  defineTest('속성: 확인 뒤 바로 화살표·Delete 가 그림에 먹는다(초점 복귀)', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await clickPicture(ed, pic);
    await applyProps(ed, '너비', { width: 50 });
    assert(await editorHasFocus(ed), '확인 뒤 키보드 초점이 편집기에 돌아옴');
    await arrowAndCheck(ed, '확인 직후');
    await openProps(ed, '취소용 열기');
    await act(ed, '취소', () => dialogCancel(ed));
    assert(await editorHasFocus(ed), '취소 뒤 키보드 초점이 편집기에 돌아옴');
    await arrowAndCheck(ed, '취소 직후');
    await openProps(ed, 'Esc 용 열기');
    await act(ed, 'Esc 로 닫기', () => press(ed, 'Escape'));
    assert(!(await dialogOpen(ed)), 'Esc 로 닫힘');
    assert(await editorHasFocus(ed), 'Esc 뒤 키보드 초점이 편집기에 돌아옴');
    await act(ed, 'Delete', () => press(ed, 'Delete'));
    assert((await listPictures(ed)).length === 0, 'Delete 로 그림 지움');
    await act(ed, '되돌리기', () => press(ed, 'Control', 'z'));
    assert((await listPictures(ed)).length === 1, '되돌리기로 그림 돌아옴');
  }),

  defineTest('속성: 배치 방식을 차례로 바꾸며 매번 끌기·화살표·크기 조절·다시 열기', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await clickPicture(ed, pic);
    await dragAndCheck(ed, '처음');
    for (const wrap of ['InFrontOfText', 'BehindText', 'Square', 'TopAndBottom', 'Tight']) {
      const p = await applyProps(ed, wrap, { [`wrap-${wrap}`]: true });
      assert(p.textWrap === wrap, `배치 ${wrap} 적용 (${p.textWrap})`);
      await dragAndCheck(ed, wrap);
      await arrowAndCheck(ed, wrap);
      await resizeAndCheck(ed, wrap);
      await openProps(ed, `다시 열기 — ${wrap}`);
      assert(await dialogGet(ed, `wrap-${wrap}`), `다시 연 창에 ${wrap} 표시`);
      await act(ed, '취소', () => dialogCancel(ed));
    }
  }),

  defineTest('속성: 글자처럼 취급 켜고 끄기 — 켜면 줄 안에, 끄면 다시 끌린다', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await clickPicture(ed, pic);
    const on = await applyProps(ed, '글자처럼 켜기', { treatAsChar: true });
    assert(on.treatAsChar === true, '글자처럼 취급 켜짐');
    const c = await first(ed);
    await act(ed, '글자처럼 상태 누르기', () => clickPicture(ed, c));
    assert((await selectedRef(ed))?.type === 'image', '글자처럼 그림도 골라짐');
    await resizeAndCheck(ed, '글자처럼');
    const off = await applyProps(ed, '글자처럼 끄기', { treatAsChar: false });
    assert(off.treatAsChar === false, '글자처럼 취급 꺼짐');
    await dragAndCheck(ed, '글자처럼 끈 뒤');
    await arrowAndCheck(ed, '글자처럼 끈 뒤');
    // 되돌리기로 켜진 상태까지 (잇단 이동은 500ms 안이면 한 번으로 묶인다 — 그래서 횟수가 아니라 상태로 본다)
    let undos = 0;
    for (; undos < 5; undos++) {
      await act(ed, `되돌리기 ${undos}`, () => press(ed, 'Control', 'z'));
      const pics = await listPictures(ed);
      assert(pics.length === 1, `되돌리기 ${undos}: 그림이 남아 있다`);
      if ((await propsOf(ed, pics[0])).treatAsChar === true) { undos++; break; }
    }
    const back = await propsOf(ed, (await listPictures(ed))[0]);
    assert(back.treatAsChar === true, `되돌리기로 글자처럼 취급 켜진 상태 (${back.treatAsChar})`);
    for (let i = 0; i < undos; i++) await act(ed, `다시 하기 ${i}`, () => press(ed, 'Control', 'y'));
    const fwd = await propsOf(ed, (await listPictures(ed))[0]);
    assert(fwd.treatAsChar === false, '다시 하기로 꺼진 상태');
  }),

  defineTest('속성: 위치 기준(종이/쪽/단/문단)과 정렬을 바꾸며 매번 끌기', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await clickPicture(ed, pic);
    const combos = [
      { horzRel: 'Paper', vertRel: 'Paper' },
      { horzRel: 'Page', vertRel: 'Page' },
      { horzRel: 'Column', vertRel: 'Para' },
      { horzRel: 'Para', vertRel: 'Para' },
      { horzRel: 'Page', horzAlign: 'Center', vertRel: 'Page', vertAlign: 'Center' },
      { horzRel: 'Page', horzAlign: 'Right', vertRel: 'Page', vertAlign: 'Bottom' },
      { horzRel: 'Paper', horzAlign: 'Left', vertRel: 'Paper', vertAlign: 'Top' },
    ];
    for (const combo of combos) {
      const label = JSON.stringify(combo);
      const p = await applyProps(ed, label, { 'wrap-Square': true, ...combo });
      assert(p.horzRelTo === combo.horzRel && p.vertRelTo === combo.vertRel, `기준 적용 ${label} (${p.horzRelTo}/${p.vertRelTo})`);
      await dragAndCheck(ed, label);
      await arrowAndCheck(ed, label);
      await resizeAndCheck(ed, label);
    }
  }),

  defineTest('속성: 크기·여백·회전·대칭·캡션·그림 효과를 바꾸고 다시 열어 값 유지, 매번 끌기', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await clickPicture(ed, pic);
    let p = await applyProps(ed, '크기', { keepRatio: false, width: 40, height: 25 });
    near(p.width, Math.round(40 * 7200 / 25.4), 30, '너비 40mm');
    near(p.height, Math.round(25 * 7200 / 25.4), 30, '높이 25mm');
    await dragAndCheck(ed, '크기');
    p = await applyProps(ed, '바깥 여백', { marginL: 3, marginT: 2, marginR: 3, marginB: 2 }, '여백');
    near(p.outerMarginLeft, Math.round(3 * 7200 / 25.4), 30, '왼쪽 바깥 여백 3mm');
    await dragAndCheck(ed, '바깥 여백');
    p = await applyProps(ed, '회전', { rotation: 30 });
    assert(p.rotationAngle === 30, `회전 30 (${p.rotationAngle})`);
    await dragAndCheck(ed, '회전');
    await resizeAndCheck(ed, '회전');
    p = await applyProps(ed, '좌우 대칭', { horzFlip: true });
    assert(p.horzFlip === true, '좌우 대칭');
    await dragAndCheck(ed, '대칭');
    p = await applyProps(ed, '캡션 아래', { 'caption-7': true }, '여백');
    assert(p.hasCaption === true, `캡션 생김 (${p.hasCaption})`);
    await dragAndCheck(ed, '캡션');
    p = await applyProps(ed, '회색조', { 'effect-GrayScale': true }, '그림');
    assert(p.effect === 'GrayScale', `효과 회색조 (${p.effect})`);
    await dragAndCheck(ed, '효과');
    // 다시 열어 표시값 확인
    await openProps(ed, '마지막 다시 열기');
    assert(Number(await dialogGet(ed, 'rotation')) === 30, '회전 칸 30');
    assert(await dialogGet(ed, 'horzFlip') === true, '좌우 대칭 칸 켜짐');
    await act(ed, '취소', () => dialogCancel(ed));
    // 되돌리기 전부 → 처음 상태
    for (let i = 0; i < 20; i++) await act(ed, `되돌리기 ${i}`, () => press(ed, 'Control', 'z'));
  }),

  defineTest('속성: 오른쪽·아래 정렬 그림도 Shift+화살표로 크기를 바꾸면 왼쪽 위 모서리는 제자리', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await clickPicture(ed, pic);
    await applyProps(ed, '오른쪽 아래 정렬', { 'wrap-Square': true, horzRel: 'Page', horzAlign: 'Right', vertRel: 'Page', vertAlign: 'Bottom' });
    const b = await first(ed);
    const p0 = await propsOf(ed);
    await act(ed, 'Shift+→', () => press(ed, 'Shift', 'ArrowRight'));
    await act(ed, 'Shift+↓', () => press(ed, 'Shift', 'ArrowDown'));
    const a = await first(ed);
    const p1 = await propsOf(ed);
    assert(p1.width > p0.width && p1.height > p0.height, `크기 커짐 (${p0.width}x${p0.height} → ${p1.width}x${p1.height})`);
    near(a.x, b.x, 1.5, '왼쪽 끝 제자리');
    near(a.y, b.y, 1.5, '위쪽 끝 제자리');
    for (let i = 0; i < 2; i++) await act(ed, `되돌리기 ${i}`, () => press(ed, 'Control', 'z'));
    const pu = await propsOf(ed, await selectedRef(ed) ?? pic);
    assert(pu.width === p0.width && pu.horzOffset === p0.horzOffset, '되돌리기로 처음 크기·오프셋');
  }),

  defineTest('속성: 그림을 두 번 누르면 개체 속성 창이 열린다(한컴)', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await act(ed, '두 번 누르기', () => openPropsDialogByDblClick(ed, pic));
    assert(await dialogOpen(ed), '속성 창 열림');
    await markDialog(ed);
    await dialogSet(ed, 'wrap-InFrontOfText', true);
    await act(ed, '확인', () => dialogOk(ed));
    assert((await propsOf(ed)).textWrap === 'InFrontOfText', '두 번 눌러 연 창에서 바꾼 값 적용');
    const before = (await listPictures(ed))[0];
    assert(before.x === pic.x && before.y === pic.y, '두 번 누르기가 그림을 옮기지 않음');
  }),

  defineTest('속성: 아무것도 안 바꾸고 확인하면 문서가 그대로다', async ({ ed, fx }) => {
    await docWithLines(ed);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await clickPicture(ed, pic);
    const before = await propsOf(ed);
    await openProps(ed);
    await act(ed, '확인', () => dialogOk(ed));
    const after = await propsOf(ed);
    for (const k of ['width', 'height', 'horzOffset', 'vertOffset', 'textWrap', 'treatAsChar', 'horzRelTo', 'vertRelTo', 'rotationAngle']) {
      assert(JSON.stringify(after[k]) === JSON.stringify(before[k]), `${k} 그대로 (${before[k]} → ${after[k]})`);
    }
  }),
];
