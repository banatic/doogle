// 칸 선택 — 마우스 끌기, F5 블록(한 번·두 번·세 번), Shift+화살표로 칸 경계 넘기, 선택 칸 지우기·서식.
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables, tableCells,
  clickCell, dragCells, healthy, typeText, press, undoDepth, undoTo,
} from './lib.mjs';

const texts = (cells) => cells.map((x) => x.text);

async function setup(ed, c) {
  await newBlankDoc(ed);
  await insertTableByGrid(ed, 3, 3);
  for (const ch of 'abcdefghi') { await typeText(ed, ch); if (ch !== 'i') await press(ed, 'Tab'); }
  const [t] = await bodyTables(ed);
  return t;
}

export const tests = [
  {
    name: '마우스로 끌어 칸 범위 선택 → Delete 로 내용 지우기 → 되돌리기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        const depth0 = await undoDepth(ed);
        await dragCells(ed, 0, t.para, t.ci, 0, 4);
        await healthy(ed, c, '칸 끌기');
        const st = await editorState(ed);
        c.ok(st.cellSel, '끌면 칸 선택 상태');
        c.eq(st.range, { startRow: 0, startCol: 0, endRow: 1, endCol: 1 }, '끈 칸 범위 2×2');
        await press(ed, 'Delete');
        await healthy(ed, c, '선택 칸 Delete');
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), ['', '', 'c', '', '', 'f', 'g', 'h', 'i'], '선택 칸 내용만 지워졌다');
        const [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [3, 3], '표 구조 그대로');
        await undoTo(ed, depth0);
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), [...'abcdefghi'], '되돌리면 내용이 돌아온다');
      });
      c.done();
    },
  },
  {
    name: 'F5 한 번·두 번·세 번 — 칸·범위·표 전체, Esc 로 풀기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        await clickCell(ed, 0, t.para, t.ci, 4);
        await press(ed, 'F5');
        let st = await editorState(ed);
        c.eq(st.range, { startRow: 1, startCol: 1, endRow: 1, endCol: 1 }, 'F5 한 번 → 캐럿 칸');
        await press(ed, 'ArrowRight');
        st = await editorState(ed);
        c.eq(st.range, { startRow: 1, startCol: 2, endRow: 1, endCol: 2 }, 'F5 한 번 뒤 → : 선택 칸 이동');
        await press(ed, 'F5');
        await press(ed, 'ArrowDown');
        st = await editorState(ed);
        c.eq(st.range, { startRow: 1, startCol: 2, endRow: 2, endCol: 2 }, 'F5 두 번 뒤 ↓ : 범위 확장');
        await press(ed, 'F5');
        st = await editorState(ed);
        c.eq(st.range, { startRow: 0, startCol: 0, endRow: 2, endCol: 2 }, 'F5 세 번 → 표 전체');
        await press(ed, 'Escape');
        st = await editorState(ed);
        c.ok(!st.cellSel && st.pos.parentParaIndex !== undefined, 'Esc → 칸 편집으로 돌아온다');
        await typeText(ed, '+');
        await healthy(ed, c, 'F5 뒤 타자');
        c.ok(texts(await tableCells(ed, 0, t.para, t.ci)).some((x) => x.includes('+')), '풀린 뒤 타자가 칸에');
      });
      c.done();
    },
  },
  {
    name: '칸 범위 선택 뒤 진하게(Ctrl+B)와 되돌리기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        const depth0 = await undoDepth(ed);
        await clickCell(ed, 0, t.para, t.ci, 0);
        await press(ed, 'F5');
        await press(ed, 'ArrowRight', { mods: ['Shift'] });
        await press(ed, 'b', { mods: ['Control'] });
        await healthy(ed, c, '칸 범위 Ctrl+B');
        const bold = await ed.page.evaluate((p, ci) => [0, 1, 2].map((k) => window.__W.getCellCharPropertiesAt(0, p, ci, k, 0, 0).bold), t.para, t.ci);
        c.eq(bold, [true, true, false], '선택한 두 칸만 진하게');
        await undoTo(ed, depth0);
        const bold2 = await ed.page.evaluate((p, ci) => [0, 1].map((k) => window.__W.getCellCharPropertiesAt(0, p, ci, k, 0, 0).bold), t.para, t.ci);
        c.eq(bold2, [false, false], '되돌리면 보통');
      });
      c.done();
    },
  },
];
