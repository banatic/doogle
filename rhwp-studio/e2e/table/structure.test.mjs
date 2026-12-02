// 구조 편집 — 줄/칸 넣기·지우기(위·아래·왼·오른), 칸 합치기·나누기, 합친 칸이 낀 줄 지우기, 표 지우기.
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables, tableCells,
  clickRibbon, clickCell, cellClientRect, contextMenuCommand, healthy, typeText, press, undo, redo,
  sleep, shot, clickButtonText, undoDepth, undoTo,
} from './lib.mjs';

const texts = (cells) => cells.map((x) => x.text);
const grid = (cells) => cells.map((x) => `${x.row},${x.col},${x.rs},${x.cs}`);

/** 3×3 표를 만들고 칸마다 글자(a..i)를 친다. */
async function setup(ed, c) {
  await newBlankDoc(ed);
  await insertTableByGrid(ed, 3, 3);
  for (const ch of 'abcdefghi') { await typeText(ed, ch); if (ch !== 'i') await press(ed, 'Tab'); }
  const [t] = await bodyTables(ed);
  c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), [...'abcdefghi'], '준비: 칸 글자');
  return t;
}

async function cellText(ed, t) { return texts(await tableCells(ed, 0, t.para, t.ci)); }
async function caretCellText(ed, t) {
  const st = await editorState(ed);
  const cells = await tableCells(ed, 0, t.para, t.ci);
  return cells[st.pos.cellIndex]?.text;
}

export const tests = [
  {
    name: '리본으로 위·아래 줄, 왼·오른 칸 추가 — 캐럿은 원래 칸',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        await clickCell(ed, 0, t.para, t.ci, 4); // e
        await clickRibbon(ed, 'table:insert-row-above', { tab: '표' });
        await healthy(ed, c, '위에 줄 추가');
        let [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [4, 3], '위에 줄 추가 뒤 크기');
        c.eq(await cellText(ed, t), ['a', 'b', 'c', '', '', '', 'd', 'e', 'f', 'g', 'h', 'i'], '빈 줄이 둘째 줄에');
        c.eq(await caretCellText(ed, t), 'e', '캐럿은 원래 칸(e)');
        await clickRibbon(ed, 'table:insert-row-below', { tab: '표' });
        [d] = await bodyTables(ed);
        c.eq(d.rows, 5, '아래에 줄 추가');
        c.eq((await cellText(ed, t)).slice(9, 12), ['', '', ''], '빈 줄이 e 줄 아래');
        c.eq(await caretCellText(ed, t), 'e', '캐럿 그대로 e');
        await clickRibbon(ed, 'table:insert-col-left', { tab: '표' });
        [d] = await bodyTables(ed);
        c.eq(d.cols, 4, '왼쪽 칸 추가');
        c.eq(await caretCellText(ed, t), 'e', '왼쪽 칸 추가 뒤 캐럿 e');
        await clickRibbon(ed, 'table:insert-col-right', { tab: '표' });
        [d] = await bodyTables(ed);
        c.eq(d.cols, 5, '오른쪽 칸 추가');
        c.eq(await caretCellText(ed, t), 'e', '오른쪽 칸 추가 뒤 캐럿 e');
        await typeText(ed, '!');
        c.ok((await cellText(ed, t)).some((x) => x.includes('e') && x.includes('!')), '추가 뒤 타자가 원래 칸(e)에');
        await healthy(ed, c, '줄·칸 추가 4번');
        for (let i = 0; i < 5; i++) await undo(ed);
        [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [3, 3], '되돌리기 5번 → 3×3');
        c.eq(await cellText(ed, t), [...'abcdefghi'], '되돌린 뒤 글자');
        for (let i = 0; i < 4; i++) await redo(ed);
        [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [5, 5], '다시 하기 4번 → 5×5');
        await healthy(ed, c, '되돌리기·다시 하기');
      });
      c.done();
    },
  },
  {
    name: '리본 줄·칸 지우기 — 마지막 줄·칸에서도 캐럿이 살아 있다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        await clickCell(ed, 0, t.para, t.ci, 8); // i (마지막 칸)
        await clickRibbon(ed, 'table:delete-row', { tab: '표' });
        await healthy(ed, c, '마지막 줄 지우기');
        let [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [2, 3], '줄 지운 뒤 크기');
        let st = await editorState(ed);
        c.ok(st.pos.cellIndex !== undefined && st.pos.cellIndex < 6, `캐럿 칸 번호가 표 안 (${st.pos.cellIndex})`);
        await typeText(ed, 'Q');
        await healthy(ed, c, '줄 지운 뒤 타자');
        c.ok((await cellText(ed, t)).some((x) => x.includes('Q')), '줄 지운 뒤 타자가 표에 들어감');
        await clickCell(ed, 0, t.para, t.ci, 5); // f (마지막 칸)
        await clickRibbon(ed, 'table:delete-col', { tab: '표' });
        await healthy(ed, c, '마지막 칸 지우기');
        [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [2, 2], '칸 지운 뒤 크기');
        st = await editorState(ed);
        c.ok(st.pos.cellIndex !== undefined && st.pos.cellIndex < 4, `캐럿 칸 번호가 표 안 (${st.pos.cellIndex})`);
        await typeText(ed, 'R');
        c.ok((await cellText(ed, t)).some((x) => x.includes('R')), '칸 지운 뒤 타자가 표에 들어감');
        await healthy(ed, c, '칸 지운 뒤 타자');
        await undo(ed); await undo(ed); await undo(ed); await undo(ed);
        [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [3, 3], '되돌리기 → 3×3');
        c.eq(await cellText(ed, t), [...'abcdefghi'], '되돌린 뒤 글자');
      });
      c.done();
    },
  },
  {
    name: '줄·칸 지우기 창(Alt+Delete)으로 칸 지우기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        await clickCell(ed, 0, t.para, t.ci, 1); // b
        await press(ed, 'Delete', { mods: ['Alt'] });
        await ed.page.waitForSelector('.dialog-wrap', { timeout: 5000 });
        // '칸' 라디오를 고르고 지우기
        const picked = await ed.page.evaluate(() => {
          const radios = [...document.querySelectorAll('.dialog-wrap input[type="radio"]')];
          const col = radios.find((r) => r.parentElement?.textContent?.includes('칸'));
          if (col) col.click();
          return radios.map((r) => `${r.value}:${r.parentElement?.textContent?.trim()}`);
        });
        c.note(`라디오 ${picked.join(',')}`);
        await clickButtonText(ed, '지우기', '.dialog-wrap');
        await healthy(ed, c, '지우기 창');
        const [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [3, 2], '칸 하나가 지워졌다');
        c.eq(await cellText(ed, t), ['a', 'c', 'd', 'f', 'g', 'i'], '가운데 칸(b,e,h)이 지워졌다');
      });
      c.done();
    },
  },
  {
    name: '칸 합치기(F5 블록·M)와 합친 칸 나누기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        const depth0 = await undoDepth(ed);
        await clickCell(ed, 0, t.para, t.ci, 0);
        await press(ed, 'F5');
        await press(ed, 'ArrowRight', { mods: ['Shift'] });
        await press(ed, 'ArrowDown', { mods: ['Shift'] });
        let st = await editorState(ed);
        c.eq(st.range, { startRow: 0, startCol: 0, endRow: 1, endCol: 1 }, '2×2 칸 범위');
        await press(ed, 'm');
        await healthy(ed, c, 'M 합치기');
        let cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells.length, 6, '칸 9→6');
        c.eq(`${cells[0].rs},${cells[0].cs}`, '2,2', '첫 칸이 2×2 로 합쳐짐');
        c.ok(cells[0].text.includes('a') && cells[0].text.includes('e'), `합친 칸에 글자 모임 (${JSON.stringify(cells[0].text)})`);
        st = await editorState(ed);
        c.ok(!st.cellSel, '합친 뒤 칸 선택 풀림');
        c.eq(st.pos.cellIndex, 0, '캐럿이 합친 칸');
        await typeText(ed, '#');
        await healthy(ed, c, '합친 뒤 타자');
        // 합친 칸 나누기: S → 창 → 기본(2줄 2칸) 나누기
        await press(ed, 'Escape');
        await clickCell(ed, 0, t.para, t.ci, 0);
        await clickRibbon(ed, 'table:cell-split', { tab: '표' });
        await ed.page.waitForSelector('.dialog-wrap', { timeout: 5000 });
        // 줄 2 · 칸 2 로 나누기(줄·칸 체크 모두 켬)
        await ed.page.evaluate(() => {
          const checks = [...document.querySelectorAll('.dialog-wrap input[type="checkbox"]')].slice(0, 2);
          for (const k of checks) if (!k.checked) k.click();
        });
        await clickButtonText(ed, '나누기(D)', '.dialog-wrap');
        await healthy(ed, c, '합친 칸 나누기');
        cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells.length, 9, '나누면 칸 9');
        c.ok(cells.every((x) => x.rs === 1 && x.cs === 1), `모두 1×1 (${grid(cells).join(' ')})`);
        await typeText(ed, '@');
        await healthy(ed, c, '나눈 뒤 타자');
        const n = await undoTo(ed, depth0);
        c.note(`되돌리기 ${n}번`);
        cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(texts(cells), [...'abcdefghi'], '되돌리기 → 처음');
        await shot(ed, 'structure-merge');
      });
      c.done();
    },
  },
  {
    name: '합친 칸이 낀 줄 지우기·칸 나누기 3×1',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        // 둘째 칸 열(b,e)을 세로로 합친다
        await clickCell(ed, 0, t.para, t.ci, 1);
        await press(ed, 'F5');
        await press(ed, 'ArrowDown', { mods: ['Shift'] });
        await press(ed, 'm');
        let cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells.length, 8, '세로 합치기 9→8');
        // 첫 줄 a 칸에서 줄 지우기 → 합친 칸이 걸친 줄
        await clickCell(ed, 0, t.para, t.ci, 0);
        await clickRibbon(ed, 'table:delete-row', { tab: '표' });
        await healthy(ed, c, '합친 칸이 걸친 줄 지우기');
        const [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [2, 3], '줄 지운 뒤 2×3');
        cells = await tableCells(ed, 0, t.para, t.ci);
        c.ok(cells.every((x) => x.row + x.rs <= 2 && x.col + x.cs <= 3), `칸 범위가 표 안 (${grid(cells).join(' ')})`);
        await typeText(ed, 'k');
        await healthy(ed, c, '줄 지운 뒤 타자');
        // 한 칸을 3줄×1칸으로 나누기
        await clickCell(ed, 0, t.para, t.ci, cells.length - 1);
        await clickRibbon(ed, 'table:cell-split', { tab: '표' });
        await ed.page.waitForSelector('.dialog-wrap', { timeout: 5000 });
        await ed.page.evaluate(() => {
          const inputs = [...document.querySelectorAll('.dialog-wrap input[type="number"]')];
          const checks = [...document.querySelectorAll('.dialog-wrap input[type="checkbox"]')];
          // 줄 수 3, 칸 나누기 끔
          if (checks[0] && !checks[0].checked) checks[0].click();
          if (checks[1] && checks[1].checked) checks[1].click();
          inputs[0].value = '3'; inputs[0].dispatchEvent(new Event('input', { bubbles: true })); inputs[0].dispatchEvent(new Event('change', { bubbles: true }));
        });
        await clickButtonText(ed, '나누기(D)', '.dialog-wrap');
        await healthy(ed, c, '3×1 나누기');
        const [d2] = await bodyTables(ed);
        c.ok(d2.cells >= cells.length + 2, `칸이 2개 이상 늘었다 (${cells.length} → ${d2.cells})`);
        for (let i = 0; i < 4; i++) await undo(ed); // 나누기·타자·줄 지우기·합치기
        const back = await tableCells(ed, 0, t.para, t.ci);
        c.eq(texts(back), [...'abcdefghi'], '되돌리기 → 처음');
      });
      c.done();
    },
  },
  {
    name: '표 지우기(차림표·Esc 후 Delete)와 되돌리기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        const r = await cellClientRect(ed, 0, t.para, t.ci, 4);
        await contextMenuCommand(ed, r.cx, r.cy, 'table:delete');
        await healthy(ed, c, '차림표 표 지우기');
        c.eq((await bodyTables(ed)).length, 0, '표가 지워졌다');
        let st = await editorState(ed);
        c.ok(st.pos.parentParaIndex === undefined, '캐럿은 본문');
        await typeText(ed, 'after');
        await healthy(ed, c, '지운 뒤 타자');
        await undo(ed); await undo(ed);
        c.eq((await bodyTables(ed)).length, 1, '되돌리면 표가 돌아온다');
        const [t2] = await bodyTables(ed);
        c.eq(await cellText(ed, t2), [...'abcdefghi'], '되돌린 표 글자');
        // Esc → 표 개체 선택 → Delete
        await clickCell(ed, 0, t2.para, t2.ci, 0);
        await press(ed, 'Escape');
        st = await editorState(ed);
        c.ok(st.tableObj, 'Esc → 표 개체 선택');
        await press(ed, 'Delete');
        await healthy(ed, c, 'Esc+Delete');
        c.eq((await bodyTables(ed)).length, 0, 'Delete 로 표가 지워졌다');
        st = await editorState(ed);
        c.ok(!st.tableObj, '지운 뒤 개체 선택 풀림');
        await typeText(ed, 'x');
        await healthy(ed, c, '지운 뒤 타자');
        await undo(ed); await undo(ed);
        c.eq((await bodyTables(ed)).length, 1, '되돌리면 표가 돌아온다(2)');
      });
      c.done();
    },
  },
  {
    name: '표 나누기·표 붙이기(차림표)와 되돌리기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        const depth0 = await undoDepth(ed);
        const r = await cellClientRect(ed, 0, t.para, t.ci, 4); // 둘째 줄
        await ed.page.mouse.click(r.x + 6, r.cy);
        await contextMenuCommand(ed, r.x + 6, r.cy, 'table:split');
        await healthy(ed, c, '표 나누기');
        let tables = await bodyTables(ed);
        c.eq(tables.map((x) => [x.rows, x.cols]), [[1, 3], [2, 3]], '1줄 + 2줄 두 표');
        let st = await editorState(ed);
        c.ok(st.pos.parentParaIndex !== undefined, '나눈 뒤 캐럿이 표 안');
        await typeText(ed, 'S');
        await healthy(ed, c, '나눈 뒤 타자');
        // 첫 표에서 표 붙이기
        const r0 = await cellClientRect(ed, 0, tables[0].para, tables[0].ci, 0);
        await ed.page.mouse.click(r0.x + 6, r0.cy);
        await contextMenuCommand(ed, r0.x + 6, r0.cy, 'table:attach');
        await healthy(ed, c, '표 붙이기');
        tables = await bodyTables(ed);
        c.eq(tables.map((x) => [x.rows, x.cols]), [[3, 3]], '다시 3×3 한 표');
        st = await editorState(ed);
        c.ok(st.pos.parentParaIndex !== undefined, '붙인 뒤 캐럿이 표 안');
        await typeText(ed, 'A');
        await healthy(ed, c, '붙인 뒤 타자');
        await undoTo(ed, depth0);
        tables = await bodyTables(ed);
        c.eq(tables.map((x) => [x.rows, x.cols]), [[3, 3]], '되돌리면 3×3');
        c.eq(texts(await tableCells(ed, 0, tables[0].para, tables[0].ci)), [...'abcdefghi'], '되돌린 뒤 글자');
      });
      c.done();
    },
  },
  {
    name: '합친 칸을 반만 걸친 범위 합치기 — 합친 칸까지 넓혀 합친다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        // 첫 칸 열 a·d 를 세로로 합친다
        await clickCell(ed, 0, t.para, t.ci, 0);
        await press(ed, 'F5');
        await press(ed, 'ArrowDown', { mods: ['Shift'] });
        await press(ed, 'm');
        let cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells.length, 8, '세로 합치기 9→8');
        // e 칸에서 F5 → Shift+← : 합친 칸(0~1줄)의 아래 반만 걸친 범위
        const eIdx = cells.findIndex((x) => x.text === 'e');
        await clickCell(ed, 0, t.para, t.ci, eIdx);
        await press(ed, 'F5');
        await press(ed, 'ArrowLeft', { mods: ['Shift'] });
        await press(ed, 'm');
        await healthy(ed, c, '반만 걸친 범위 합치기');
        cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(`${cells[0].rs},${cells[0].cs}`, '2,2', '합친 칸까지 넓혀 2×2 로 합쳤다');
        c.eq(cells.length, 6, '칸 8→6');
      });
      c.done();
    },
  },
];
