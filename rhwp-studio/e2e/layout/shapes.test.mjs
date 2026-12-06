// 도형·글상자 — 넣기(끌어 그리기), 고르기, 옮기기, 크기 조절, 글상자 안 타자, 순서, 묶기, 복사·붙여 넣기·지우기,
// 되돌리기/다시 하기, 저장 → 다시 열기, 속성 창 뒤 다시 옮기기.
import path from 'node:path';
import {
  T, Checks, inPage, newBlank, sleep, typeText, clickRibbon, openRibbonTab, act, editorHasFocus, listControls,
  pageToClient, press, undoDepth, saveAndReopen, OUT_DIR, openOverlays, closeAllOverlays, bodyText, insertTableGrid,
} from './lib.mjs';

const SHAPE_TYPES = ['shape', 'line', 'group'];

async function shapes(ed) {
  return (await listControls(ed)).filter((c) => SHAPE_TYPES.includes(c.type) && !c.headerFooter);
}

async function selected(ed) {
  return inPage(ed, (ih) => {
    if (!ih.cursor.isInPictureObjectSelection()) return null;
    const r = ih.cursor.getSelectedPictureRef?.();
    const all = ih.cursor.getSelectedPictureRefs?.() ?? (r ? [r] : []);
    return { ref: r ? JSON.parse(JSON.stringify(r)) : null, count: all.length };
  });
}

/** 리본 [도형] → 도형 고르기 판에서 n 번째(0=직선,1=사각형,2=타원,…) → 쪽 좌표 a→b 로 끌어 그린다. */
async function drawShape(ed, kind, a, b) {
  const before = (await shapes(ed)).length;
  await clickRibbon(ed, 'insert:shape', 'insert');
  await ed.page.waitForSelector('.shape-picker', { visible: true, timeout: 5000 });
  const idx = { line: 0, rectangle: 1, ellipse: 2, arc: 4 }[kind];
  const btn = await ed.page.evaluate((i) => { const el = document.querySelectorAll('.shape-picker .shape-picker-btn')[i]; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, idx);
  await ed.page.mouse.click(btn.x, btn.y);
  await sleep(150);
  return dragDraw(ed, a, b, before);
}

async function dragDraw(ed, a, b, before) {
  const p = await pageToClient(ed, a.page ?? 0, a.x, a.y);
  const q = await pageToClient(ed, a.page ?? 0, b.x, b.y);
  const m = ed.page.mouse;
  await m.move(p.x, p.y);
  await m.down();
  await m.move((p.x + q.x) / 2, (p.y + q.y) / 2, { steps: 4 });
  await m.move(q.x, q.y, { steps: 4 });
  await m.up();
  await sleep(400);
  await ed.alive('도형 그리기');
  const after = await shapes(ed);
  if (after.length <= before) throw new Error(`도형이 생기지 않았다 (${before} → ${after.length})`);
  return after;
}

async function drawTextbox(ed, a, b) {
  const before = (await shapes(ed)).length;
  await clickRibbon(ed, 'insert:textbox', 'insert');
  await sleep(150);
  return dragDraw(ed, a, b, before);
}

async function clickShape(ed, s, rel = { x: 0.5, y: 0.5 }, opts = {}) {
  const p = await pageToClient(ed, s.page, s.x + s.w * rel.x, s.y + s.h * rel.y);
  await ed.page.mouse.click(p.x, p.y, opts);
  await sleep(200);
  return p;
}

async function undo(ed) { await press(ed, 'Control', 'z'); await sleep(250); }
async function redo(ed) { await press(ed, 'Control', 'y'); await sleep(250); }

export default [
  T('도형: 사각형 끌어 그리기 → 되돌리기·다시 하기', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'shape test line');
    const c = new Checks();
    const d0 = await undoDepth(ed);
    const list = await act(ed, '사각형 그리기', () => drawShape(ed, 'rectangle', { x: 150, y: 200 }, { x: 350, y: 320 }));
    c.eq(list.length, 1, '도형 1개');
    const s = list[0];
    c.ok(Math.abs(s.w - 200) < 6 && Math.abs(s.h - 120) < 6, `끈 크기대로 그려져야 한다: ${s.w.toFixed(1)}×${s.h.toFixed(1)}`);
    c.ok(Math.abs(s.x - 150) < 6 && Math.abs(s.y - 200) < 6, `끈 자리에 그려져야 한다: (${s.x.toFixed(1)},${s.y.toFixed(1)})`);
    c.ok(!!(await selected(ed)), '그린 도형이 골라져 있어야 한다');
    c.ok((await undoDepth(ed)) > d0, `도형 넣기가 되돌리기 기록에 남아야 한다(깊이 ${d0} → ${await undoDepth(ed)})`);
    await undo(ed);
    c.eq((await shapes(ed)).length, 0, 'Ctrl+Z 로 도형이 없어져야 한다');
    c.eq(await bodyText(ed), 'shape test line', 'Ctrl+Z 뒤 본문 글은 그대로');
    await redo(ed);
    c.eq((await shapes(ed)).length, 1, 'Ctrl+Y 로 도형이 돌아와야 한다');
    c.done();
  }),

  T('도형: 맨 앞 도형의 테두리를 눌러 고른 뒤에도 편집이 된다(편집 오류 경계가 문서를 막지 않는다)', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'lock test');
    const c = new Checks();
    const [s] = await drawShape(ed, 'rectangle', { x: 150, y: 200 }, { x: 300, y: 300 });
    const body = await pageToClient(ed, 0, 400, 110);
    await ed.page.mouse.click(body.x, body.y);
    await sleep(150);
    // 테두리(왼쪽 변 가운데) 누르기 — 한 개뿐이니 이미 맨 앞
    const edge = await pageToClient(ed, s.page, s.x, s.y + s.h / 2);
    await act(ed, '테두리 누르기', async () => { await ed.page.mouse.click(edge.x, edge.y); await sleep(200); });
    c.ok(!!(await selected(ed)), '테두리를 누르면 도형이 골라져야 한다');
    const state = await ed.page.evaluate(() => window.__docHub?.focused?.engine?.inputHandler?.commandErrors?.state?.().status ?? window.__inputHandler?.commandErrors?.state?.().status ?? null);
    c.ok(state === null || state === 'ready', `편집 오류 경계가 막혔다: ${state}`);
    // 본문으로 돌아가 타자
    await ed.page.mouse.click(body.x, body.y);
    await press(ed, 'End');
    await typeText(ed, 'Z');
    c.eq(await bodyText(ed), 'lock testZ', '테두리를 누른 뒤 친 글자가 들어가야 한다');
    // 둘째 도형을 그린 뒤 첫째를 고르고 Shift+누르기로 둘째(이미 맨 앞)를 더한다
    const list = await drawShape(ed, 'ellipse', { x: 200, y: 240 }, { x: 340, y: 340 });
    const ell = list.find((x) => Math.abs(x.x - 200) < 6);
    await ed.page.mouse.click(body.x, body.y);
    const a = await pageToClient(ed, s.page, s.x + 15, s.y + 15);
    await ed.page.mouse.click(a.x, a.y);
    await sleep(150);
    const b = await pageToClient(ed, ell.page, ell.x + ell.w - 15, ell.y + ell.h / 2);
    await act(ed, 'Shift+누르기', async () => {
      await ed.page.keyboard.down('Shift'); await ed.page.mouse.click(b.x, b.y); await ed.page.keyboard.up('Shift'); await sleep(200);
    });
    const state2 = await ed.page.evaluate(() => window.__docHub?.focused?.engine?.inputHandler?.commandErrors?.state?.().status ?? window.__inputHandler?.commandErrors?.state?.().status ?? null);
    c.ok(state2 === null || state2 === 'ready', `Shift+누르기 뒤 편집 오류 경계가 막혔다: ${state2}`);
    await ed.page.mouse.click(body.x, body.y);
    await press(ed, 'End');
    await typeText(ed, 'Y');
    c.eq(await bodyText(ed), 'lock testZY', 'Shift+누르기로 맨 앞 도형을 더한 뒤 친 글자가 들어가야 한다');
    // 도형 지우기도 되어야 한다
    await ed.page.mouse.click(a.x, a.y);
    await sleep(200);
    await press(ed, 'Delete');
    c.eq((await shapes(ed)).length, 1, '고른 도형을 Delete 로 지울 수 있어야 한다');
    c.done();
  }),

  T('도형: 표 칸 안에 캐럿이 있을 때 그린 도형 — 본문 글이 쪼개지거나 바뀌지 않는다', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'before');
    await press(ed, 'Enter');
    await insertTableGrid(ed, 2, 2);
    const c = new Checks();
    const tbl = (await listControls(ed, ['table']))[0];
    const p = await pageToClient(ed, tbl.page, tbl.x + 20, tbl.y + 8);
    await ed.page.mouse.click(p.x, p.y);
    await typeText(ed, 'ab');
    const text0 = await bodyText(ed);
    const len0 = await inPage(ed, (ih, wasm) => [0, 1, 2].map((i) => { try { return wasm.getParagraphLength(0, i); } catch { return -1; } }));
    await act(ed, '칸 캐럿에서 도형', () => drawShape(ed, 'rectangle', { x: 150, y: 320 }, { x: 300, y: 420 }));
    c.eq(await bodyText(ed), text0, '본문 글이 그대로');
    const len1 = await inPage(ed, (ih, wasm) => [0, 1, 2].map((i) => { try { return wasm.getParagraphLength(0, i); } catch { return -1; } }));
    c.eq(len1, len0, '본문 문단 길이가 그대로(첫 문단 글자 사이에 개체 표식이 들어가지 않는다)');
    const sh = await shapes(ed);
    c.eq(sh.length, 1, '도형 1개');
    // 2026-12-06: 도형은 캐럿 문단이 아니라 **그린 자리 근처의 본문 문단**에 붙는다(다른 쪽에 그린 도형이 캐럿 쪽에
    // 생기던 결함 수정). 표 아래에 그렸으니 표를 지닌 문단이나 그 다음 빈 문단이다. 칸 안 문단 번호가 본문에 새면 안 된다
    // (그 경우 위의 글·문단 길이 확인이 깨진다).
    if (sh[0]) c.ok(sh[0].ppi === tbl.ppi || sh[0].ppi === tbl.ppi + 1, `도형은 표 문단(${tbl.ppi}) 또는 그 다음 본문 문단에 붙어야 한다: ${sh[0].ppi}`);
    await undo(ed);
    c.eq((await shapes(ed)).length, 0, '되돌리면 없어진다');
    c.done();
  }),

  T('도형: 오른쪽 단추 → 캡션 넣기 뒤 타자해도 문서가 막히지 않는다', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'cap');
    const c = new Checks();
    const [s] = await drawShape(ed, 'rectangle', { x: 150, y: 200 }, { x: 300, y: 300 });
    const p = await pageToClient(ed, s.page, s.x + s.w / 2, s.y + s.h / 2);
    await ed.page.mouse.click(p.x, p.y, { button: 'right' });
    await sleep(250);
    const item = await ed.page.$('.context-menu .md-item[data-cmd="insert:caption-toggle"]:not(.disabled)');
    c.ok(!!item, '차림표에 캡션 넣기가 있어야 한다');
    if (item) { await item.click(); await sleep(300); } else await press(ed, 'Escape');
    await act(ed, '캡션 뒤 타자', () => typeText(ed, 'Q'));
    const state = await inPage(ed, (ih) => ih.commandErrors?.state?.().status ?? null);
    c.ok(state === null || state === 'ready', `캡션 넣기 뒤 타자로 편집 오류 경계가 막혔다: ${state}`);
    const body = await pageToClient(ed, 0, 400, 110);
    await ed.page.mouse.click(body.x, body.y);
    await press(ed, 'End');
    await typeText(ed, 'Z');
    c.ok((await bodyText(ed)).endsWith('Z'), `그 뒤 본문 타자가 들어가야 한다: ${JSON.stringify(await bodyText(ed))}`);
    c.done();
  }),

  T('도형: 타원·직선·호, 글상자 그리기 → 글상자 안 타자 → 되돌리기', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'x');
    const c = new Checks();
    await act(ed, '타원', () => drawShape(ed, 'ellipse', { x: 120, y: 160 }, { x: 220, y: 230 }));
    await act(ed, '직선', () => drawShape(ed, 'line', { x: 260, y: 160 }, { x: 400, y: 200 }));
    await act(ed, '호', () => drawShape(ed, 'arc', { x: 420, y: 160 }, { x: 500, y: 230 }));
    const tb = await act(ed, '글상자', () => drawTextbox(ed, { x: 150, y: 300 }, { x: 400, y: 380 }));
    c.eq(tb.length, 4, `도형 4개(타원·직선·호·글상자): ${tb.map((x) => x.type).join(',')}`);
    // 한컴: 글상자를 그리면 바로 그 안에 캐럿이 있다 — 곧바로 친다
    const pos0 = await inPage(ed, (ih) => JSON.parse(JSON.stringify(ih.getCursorPosition())));
    await typeText(ed, 'INBOX');
    const pos1 = await inPage(ed, (ih) => JSON.parse(JSON.stringify(ih.getCursorPosition())));
    c.ok(pos1.isTextBox || pos1.cellPath || pos1.parentParaIndex !== undefined, `글상자 안에 캐럿이 있어야 한다: ${JSON.stringify(pos1)} (처음 ${JSON.stringify(pos0)})`);
    c.ok(!(await bodyText(ed)).includes('INBOX'), '글상자 글이 본문에 들어가면 안 된다');
    // 다른 곳을 누른 뒤 글상자 안을 다시 누르면 그 안으로 들어간다
    const box = tb.find((x) => Math.abs(x.y - 300) < 8) ?? tb[tb.length - 1];
    const body = await pageToClient(ed, 0, 400, 110);
    await ed.page.mouse.click(body.x, body.y);
    await clickShape(ed, box, { x: 0.6, y: 0.5 });
    const pos2 = await inPage(ed, (ih) => JSON.parse(JSON.stringify(ih.getCursorPosition())));
    c.ok(pos2.isTextBox === true, `글상자 안을 누르면 캐럿이 들어가야 한다: ${JSON.stringify(pos2)}`);
    // 되돌리기: 글 → 글상자 순으로 없어진다
    for (let i = 0; i < 12 && (await shapes(ed)).length > 3; i++) await undo(ed);
    c.eq((await shapes(ed)).length, 3, '되돌리기로 글상자가 없어진다');
    c.done();
  }),

  T('도형: 고르기 → 화살표로 옮기기 → 끌어 옮기기 → 손잡이로 크기 조절 → 되돌리기', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'move test');
    const c = new Checks();
    let [s] = await drawShape(ed, 'rectangle', { x: 150, y: 200 }, { x: 300, y: 300 });
    // 다른 곳 눌러 풀고 다시 고르기
    const body = await pageToClient(ed, 0, 400, 110);
    await ed.page.mouse.click(body.x, body.y);
    await sleep(150);
    c.ok(!(await selected(ed)), '본문 누르면 선택이 풀려야 한다');
    await clickShape(ed, s);
    c.ok(!!(await selected(ed)), '도형을 누르면 골라져야 한다');
    const d0 = await undoDepth(ed);
    await act(ed, '오른쪽 화살표 ×3', async () => { for (let i = 0; i < 3; i++) await press(ed, 'ArrowRight'); });
    let [s1] = await shapes(ed);
    c.ok(s1.x > s.x + 1, `화살표로 오른쪽으로 옮겨져야 한다: ${s.x.toFixed(1)} → ${s1.x.toFixed(1)}`);
    // 끌어 옮기기
    const from = await pageToClient(ed, s1.page, s1.x + s1.w / 2, s1.y + s1.h / 2);
    await act(ed, '끌어 옮기기', async () => {
      const m = ed.page.mouse;
      await m.move(from.x, from.y); await m.down();
      for (let i = 1; i <= 8; i++) { await m.move(from.x + 10 * i, from.y + 8 * i); await sleep(16); }
      await m.up(); await sleep(300);
    });
    const [s2] = await shapes(ed);
    const zoom = from.zoom || 1;
    c.ok(Math.abs((s2.x - s1.x) * zoom - 80) < 8 && Math.abs((s2.y - s1.y) * zoom - 64) < 8, `끈 만큼 옮겨져야 한다: Δ(${((s2.x - s1.x) * zoom).toFixed(1)}, ${((s2.y - s1.y) * zoom).toFixed(1)}) 기대 (80,64)`);
    // 손잡이(오른쪽 아래)로 크기 조절
    const se = await pageToClient(ed, s2.page, s2.x + s2.w, s2.y + s2.h);
    await act(ed, '손잡이 끌기', async () => {
      const m = ed.page.mouse;
      await m.move(se.x - 1, se.y - 1); await m.down();
      for (let i = 1; i <= 6; i++) { await m.move(se.x - 1 + 8 * i, se.y - 1 + 5 * i); await sleep(16); }
      await m.up(); await sleep(300);
    });
    const [s3] = await shapes(ed);
    c.ok(s3.w > s2.w + 20 && s3.h > s2.h + 10, `크기가 커져야 한다: ${s2.w.toFixed(0)}×${s2.h.toFixed(0)} → ${s3.w.toFixed(0)}×${s3.h.toFixed(0)}`);
    // 되돌리기 — 크기 → 끌기 → 화살표 순으로 처음 자리까지
    for (let i = 0; i < 10 && (await undoDepth(ed)) > d0; i++) await undo(ed);
    const [s4] = await shapes(ed);
    c.ok(s4 && Math.abs(s4.x - s.x) < 1 && Math.abs(s4.y - s.y) < 1 && Math.abs(s4.w - s.w) < 1, `되돌리면 처음 자리·크기: ${JSON.stringify(s4 && { x: s4.x, y: s4.y, w: s4.w })} 기대 ${JSON.stringify({ x: s.x, y: s.y, w: s.w })}`);
    c.done();
  }),

  T('도형: 복사·붙여 넣기·지우기·되돌리기', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'copy test');
    const c = new Checks();
    const [s] = await drawShape(ed, 'rectangle', { x: 150, y: 200 }, { x: 260, y: 280 });
    await clickShape(ed, s);
    await act(ed, 'Ctrl+C', () => press(ed, 'Control', 'c'));
    const body = await pageToClient(ed, 0, 300, 110);
    await ed.page.mouse.click(body.x, body.y);
    await press(ed, 'End');
    await act(ed, 'Ctrl+V', () => press(ed, 'Control', 'v'));
    await sleep(400);
    c.eq((await shapes(ed)).length, 2, '붙여 넣으면 도형 2개');
    const list = await shapes(ed);
    await clickShape(ed, list[list.length - 1]);
    await act(ed, 'Delete', () => press(ed, 'Delete'));
    c.eq((await shapes(ed)).length, 1, 'Delete 로 하나 지워져야 한다');
    c.ok(await editorHasFocus(ed), '지운 뒤 초점이 편집기에');
    await undo(ed);
    c.eq((await shapes(ed)).length, 2, '되돌리면 지운 도형이 돌아온다');
    c.done();
  }),

  T('도형: 순서(맨 앞·맨 뒤)·묶기·풀기 — 오른쪽 단추 차림표', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'z');
    const c = new Checks();
    await drawShape(ed, 'rectangle', { x: 150, y: 200 }, { x: 300, y: 300 });
    const list = await drawShape(ed, 'ellipse', { x: 200, y: 240 }, { x: 340, y: 340 });
    const z = async () => inPage(ed, (ih, wasm) => wasm.getPageControlLayout(0).controls.filter((x) => x.type === 'shape').map((x) => ({ ci: x.controlIdx, para: x.paraIdx, z: x.zOrder })));
    const z0 = await z();
    // 첫 도형(사각형)의 겹치지 않는 부분을 눌러 고르고 → 맨 앞으로
    const rect = list.find((x) => Math.abs(x.x - 150) < 6);
    const p = await pageToClient(ed, rect.page, rect.x + 15, rect.y + 15);
    await ed.page.mouse.click(p.x, p.y);
    await sleep(150);
    await ed.page.mouse.click(p.x, p.y, { button: 'right' });
    await sleep(250);
    const items = await ed.page.evaluate(() => [...document.querySelectorAll('.context-menu .md-item')].map((x) => `${x.dataset.cmd}${x.classList.contains('disabled') ? '(off)' : ''}`));
    const front = await ed.page.$('.context-menu .md-item[data-cmd="insert:arrange-front"]:not(.disabled)');
    c.ok(!!front, `차림표에 '맨 앞으로' 가 켜져 있어야 한다: ${items.join(',')}`);
    if (front) { await front.click(); await sleep(300); }
    else await press(ed, 'Escape');
    const z1 = await z();
    c.ok(JSON.stringify(z1) !== JSON.stringify(z0), `맨 앞으로 뒤 순서가 바뀌어야 한다: ${JSON.stringify(z0)} → ${JSON.stringify(z1)}`);
    await undo(ed);
    c.eq(await z(), z0, '되돌리면 처음 순서');
    // 둘 다 고르기(Shift+누르기) → 묶기
    const ell = list.find((x) => Math.abs(x.x - 200) < 6);
    await ed.page.mouse.click(p.x, p.y);
    await sleep(120);
    const q = await pageToClient(ed, ell.page, ell.x + ell.w - 15, ell.y + ell.h / 2);
    await ed.page.keyboard.down('Shift');
    await ed.page.mouse.click(q.x, q.y);
    await ed.page.keyboard.up('Shift');
    await sleep(200);
    const sel = await selected(ed);
    c.eq(sel?.count, 2, 'Shift+누르기로 둘 고르기');
    const g = await ed.page.evaluate(() => window.rhwpStudio.automation.isEnabled('insert:group-shapes'));
    c.ok(g, '둘 고르면 묶기가 켜져야 한다');
    if (g) {
      await ed.page.mouse.click(q.x, q.y, { button: 'right' });
      await sleep(250);
      const gi = await ed.page.$('.context-menu .md-item[data-cmd="insert:group-shapes"]:not(.disabled)');
      if (gi) { await gi.click(); } else { await press(ed, 'Escape'); await ed.page.evaluate(() => window.rhwpStudio.automation.execute('insert:group-shapes')); }
      await sleep(300);
      const after = await listControls(ed);
      c.ok(after.some((x) => x.type === 'group'), `묶기 뒤 묶음 개체가 있어야 한다: ${after.map((x) => x.type).join(',')}`);
      await undo(ed);
      const back = await listControls(ed);
      c.eq(back.filter((x) => x.type === 'shape').length, 2, '묶기 되돌리면 도형 2개');
    }
    c.done();
  }),

  T('도형: 속성 창(선·채우기·크기) 바꾼 직후 다시 끌어 옮기기, 저장 → 다시 열기', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'props');
    const c = new Checks();
    const [s] = await drawShape(ed, 'rectangle', { x: 150, y: 200 }, { x: 300, y: 300 });
    // 오른쪽 단추 → 개체 속성 (도형 두 번 누르기는 지금 속성 창을 열지 않고 선택을 푼다 — 보고 항목)
    const p = await pageToClient(ed, s.page, s.x + s.w / 2, s.y + s.h / 2);
    let open = false;
    {
      await ed.page.mouse.click(p.x, p.y, { button: 'right' });
      await sleep(250);
      const it = await ed.page.$('.context-menu .md-item[data-cmd="insert:picture-props"]:not(.disabled)');
      if (it) { await it.click(); await sleep(400); }
      open = (await openOverlays(ed)).length > 0;
    }
    c.ok(open, '도형 속성 창이 열려야 한다(두 번 누르기 또는 오른쪽 단추 → 개체 속성)');
    if (open) {
      // 너비 칸을 바꾼다: 첫 번째 dialog-input
      const w = await ed.page.$('.dialog-wrap input.dialog-input');
      // 숫자 칸은 세 번 누르기로 글이 골라지지 않는다 — 초점 뒤 Ctrl+A 로 고르고 친다
      if (w) { await w.focus(); await press(ed, 'Control', 'a'); await ed.page.keyboard.type('60'); await ed.page.keyboard.press('Tab'); }
      const ok = await ed.page.$('.dialog-wrap .dialog-btn-primary');
      if (ok) await ok.click();
      await sleep(400);
      await closeAllOverlays(ed);
    }
    const [s1] = await shapes(ed);
    c.ok(Math.abs(s1.w - 60 * 96 / 25.4) < 3, `너비 60mm 로 바뀌어야 한다: ${s1.w.toFixed(1)}px (기대 ${(60 * 96 / 25.4).toFixed(1)})`);
    c.ok(await editorHasFocus(ed), '속성 창 확인 뒤 초점이 편집기에');
    // 곧바로 끌어 옮기기
    const from = await pageToClient(ed, s1.page, s1.x + s1.w / 2, s1.y + s1.h / 2);
    await act(ed, '속성 뒤 끌기', async () => {
      const m = ed.page.mouse;
      await m.move(from.x, from.y); await m.down();
      for (let i = 1; i <= 8; i++) { await m.move(from.x + 6 * i, from.y + 5 * i); await sleep(16); }
      await m.up(); await sleep(300);
    });
    const [s2] = await shapes(ed);
    c.ok(Math.abs((s2.x - s1.x) * from.zoom - 48) < 8, `속성 바꾼 뒤에도 끌어 옮겨져야 한다: Δx ${((s2.x - s1.x) * from.zoom).toFixed(1)} 기대 48`);
    // 저장 → 다시 열기
    for (const fmt of ['hwp', 'hwpx']) {
      await saveAndReopen(ed, `shape-props-${Date.now()}`, fmt);
      const re = await shapes(ed);
      c.eq(re.length, 1, `${fmt} 다시 열기 뒤 도형 1개`);
      if (re[0]) c.ok(Math.abs(re[0].w - s2.w) < 2 && Math.abs(re[0].x - s2.x) < 2 && Math.abs(re[0].y - s2.y) < 2, `${fmt} 다시 열기 뒤 자리·크기 같음: ${JSON.stringify({ x: re[0].x, y: re[0].y, w: re[0].w })} vs ${JSON.stringify({ x: s2.x, y: s2.y, w: s2.w })}`);
    }
    c.done();
  }),

  T('도형: 머리말 편집 중 도형·글상자 넣기 — 본문이 아니라 머리말에(또는 막힘)', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'body');
    const c = new Checks();
    await clickRibbon(ed, 'page:header-create', 'page');
    await sleep(300);
    await typeText(ed, 'H');
    const bodyBefore = await inPage(ed, (ih, wasm) => ({ n: wasm.getParagraphCount(0), len: wasm.getParagraphLength(0, 0) }));
    const enabled = await ed.page.evaluate(() => window.rhwpStudio.automation.isEnabled('insert:shape'));
    if (enabled) {
      await clickRibbon(ed, 'insert:shape', 'insert');
      const picker = await ed.page.waitForSelector('.shape-picker', { visible: true, timeout: 2000 }).catch(() => null);
      if (picker) {
        const btn = await ed.page.evaluate(() => { const el = document.querySelectorAll('.shape-picker .shape-picker-btn')[1]; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
        await ed.page.mouse.click(btn.x, btn.y);
      }
      const a = await pageToClient(ed, 0, 200, 40);
      const b = await pageToClient(ed, 0, 260, 70);
      const m = ed.page.mouse;
      await m.move(a.x, a.y); await m.down(); await m.move(b.x, b.y, { steps: 5 }); await m.up();
      await sleep(400);
    }
    const bodyAfter = await inPage(ed, (ih, wasm) => ({ n: wasm.getParagraphCount(0), len: wasm.getParagraphLength(0, 0) }));
    const bodyShapes = await shapes(ed);
    c.eq(bodyShapes.length, 0, `머리말 편집 중 그린 도형이 본문에 들어갔다 (본문 도형 ${bodyShapes.length})`);
    c.eq(bodyAfter, bodyBefore, '본문 문단이 바뀌면 안 된다');
    c.done();
  }),
];
