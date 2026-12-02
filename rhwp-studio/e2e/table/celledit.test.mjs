// 칸 안 편집 — 타자·한글 조합·Enter·Tab/Shift+Tab·화살표 칸 넘기·서식·지우기 경계.
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables, tableCells,
  healthy, typeText, typeHangul, press, undo, redo, shot, sleep, clickCell, clickRibbon,
} from './lib.mjs';

async function setup(ed, c, r = 3, k = 3) {
  await newBlankDoc(ed);
  await typeText(ed, 'before');
  await press(ed, 'Enter');
  await insertTableByGrid(ed, r, k);
  const [t] = await bodyTables(ed);
  c.ok(t && t.rows === r && t.cols === k, `표 ${r}×${k}`);
  return t;
}

const texts = (cells) => cells.map((x) => x.text);

export const tests = [
  {
    name: '타자·한글 조합·Enter 로 칸 줄 늘리기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        const h0 = await ed.page.evaluate((p, ci) => window.__W.getTableCellBboxes(0, p, ci)[0].h, t.para, t.ci);
        await typeText(ed, 'ab');
        await typeHangul(ed, '한글');
        await healthy(ed, c, '타자·한글');
        await press(ed, 'Enter');
        await typeText(ed, 'line2');
        await press(ed, 'Enter');
        await typeText(ed, 'line3');
        await healthy(ed, c, 'Enter 두 번');
        const cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells[0].text, 'ab한글\nline2\nline3', '첫 칸 세 문단');
        const h1 = await ed.page.evaluate((p, ci) => window.__W.getTableCellBboxes(0, p, ci)[0].h, t.para, t.ci);
        c.ok(h1 > h0 * 2, `칸 높이가 늘었다 (${h0.toFixed(1)} → ${h1.toFixed(1)})`);
        // 되돌리기로 Enter 취소
        for (let i = 0; i < 4; i++) await undo(ed);
        await healthy(ed, c, '되돌리기');
        const cells2 = await tableCells(ed, 0, t.para, t.ci);
        c.ok(!cells2[0].text.includes('line3'), `되돌리기 뒤 (${JSON.stringify(cells2[0].text)})`);
        for (let i = 0; i < 4; i++) await redo(ed);
        const cells3 = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells3[0].text, 'ab한글\nline2\nline3', '다시 하기 뒤 그대로');
      });
      c.done();
    },
  },
  {
    name: 'Tab·Shift+Tab 칸 이동과 마지막 칸 Tab 줄 추가',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c, 2, 2);
        await typeText(ed, 'a');
        await press(ed, 'Tab'); await typeText(ed, 'b');
        await press(ed, 'Tab'); await typeText(ed, 'c');
        await press(ed, 'Tab'); await typeText(ed, 'd');
        await healthy(ed, c, 'Tab 이동 타자');
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), ['a', 'b', 'c', 'd'], '칸 글자');
        await press(ed, 'Tab', { mods: ['Shift'] });
        let st = await editorState(ed);
        c.eq(st.pos.cellIndex, 2, 'Shift+Tab → 셋째 칸');
        await press(ed, 'Tab', { mods: ['Shift'] });
        await press(ed, 'Tab', { mods: ['Shift'] });
        st = await editorState(ed);
        c.eq(st.pos.cellIndex, 0, 'Shift+Tab 두 번 더 → 첫 칸');
        // 마지막 칸으로 가서 Tab
        await clickCell(ed, 0, t.para, t.ci, 3);
        await press(ed, 'End');
        await press(ed, 'Tab');
        await healthy(ed, c, '마지막 칸 Tab');
        const [t2] = await bodyTables(ed);
        c.eq([t2.rows, t2.cols], [3, 2], '줄이 하나 늘었다');
        st = await editorState(ed);
        c.eq(st.pos.cellIndex, 4, '새 줄 첫 칸에 캐럿');
        await typeText(ed, 'e');
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), ['a', 'b', 'c', 'd', 'e', ''], '새 줄 타자');
      });
      c.done();
    },
  },
  {
    name: '화살표로 칸 넘기·표 밖으로 나가기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c, 2, 2);
        await typeText(ed, 'xy');
        await press(ed, 'ArrowRight');
        let st = await editorState(ed);
        c.eq(st.pos.cellIndex, 1, '칸 끝에서 → : 다음 칸');
        await press(ed, 'ArrowLeft');
        st = await editorState(ed);
        c.eq([st.pos.cellIndex, st.pos.charOffset], [0, 2], '다음 칸 처음에서 ← : 앞 칸 끝');
        await press(ed, 'ArrowDown');
        st = await editorState(ed);
        c.eq(st.pos.cellIndex, 2, '↓ : 아래 칸');
        await press(ed, 'ArrowDown');
        st = await editorState(ed);
        c.ok(st.pos.parentParaIndex === undefined, `마지막 줄에서 ↓ : 표 밖 (pos ${JSON.stringify(st.pos)})`);
        await press(ed, 'ArrowUp');
        st = await editorState(ed);
        c.ok(st.pos.parentParaIndex !== undefined, '표 아래에서 ↑ : 표 안으로');
        await clickCell(ed, 0, t.para, t.ci, 0);
        await press(ed, 'Home');
        await press(ed, 'ArrowUp');
        st = await editorState(ed);
        c.ok(st.pos.parentParaIndex === undefined && st.pos.paragraphIndex <= t.para, `첫 줄에서 ↑ : 표 밖 위쪽 (pos ${JSON.stringify(st.pos)})`);
        await healthy(ed, c, '화살표 이동');
      });
      c.done();
    },
  },
  {
    name: '칸 처음 Backspace·칸 끝 Delete 는 칸을 넘지 않는다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c, 2, 2);
        await typeText(ed, 'a'); await press(ed, 'Tab'); await typeText(ed, 'b');
        await press(ed, 'Home');
        await press(ed, 'Backspace');
        await press(ed, 'Backspace');
        await healthy(ed, c, '칸 처음 Backspace');
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), ['a', 'b', '', ''], 'Backspace 가 앞 칸을 지우지 않는다');
        await press(ed, 'End');
        await press(ed, 'Delete');
        await press(ed, 'Delete');
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), ['a', 'b', '', ''], 'Delete 가 다음 칸을 지우지 않는다');
        const [t2] = await bodyTables(ed);
        c.eq([t2.rows, t2.cols], [2, 2], '표 구조 그대로');
        await healthy(ed, c, '칸 끝 Delete');
      });
      c.done();
    },
  },
  {
    name: '칸 안 서식(진하게)과 되돌리기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c, 2, 2);
        await typeText(ed, 'bold');
        await press(ed, 'Home', { mods: ['Shift'] });
        await press(ed, 'b', { mods: ['Control'] });
        await healthy(ed, c, 'Ctrl+B');
        const bold = await ed.page.evaluate((p, ci) => window.__W.getCellCharPropertiesAt(0, p, ci, 0, 0, 1).bold, t.para, t.ci);
        c.eq(bold, true, '칸 글자가 진하게');
        await undo(ed);
        const bold2 = await ed.page.evaluate((p, ci) => window.__W.getCellCharPropertiesAt(0, p, ci, 0, 0, 1).bold, t.para, t.ci);
        c.eq(bold2, false, '되돌리면 보통');
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci))[0], 'bold', '글자는 그대로');
      });
      c.done();
    },
  },
  {
    name: '칸 안 글자 블록 지우기·칸 밖 클릭 후 다시 칸 클릭',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c, 2, 2);
        await typeText(ed, 'hello world');
        await press(ed, 'ArrowLeft', { times: 5, mods: ['Shift'] });
        await press(ed, 'Delete');
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci))[0], 'hello ', '블록 지우기');
        await typeHangul(ed, '세상');
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci))[0], 'hello 세상', '한글 이어 치기');
        // 칸 밖(본문 첫 문단) 클릭 → 다시 둘째 칸 클릭 → 타자
        await press(ed, 'Home', { mods: ['Control'] });
        await clickCell(ed, 0, t.para, t.ci, 3);
        await typeText(ed, 'Z');
        await healthy(ed, c, '칸 클릭 타자');
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci))[3], 'Z', '넷째 칸 클릭 후 타자');
        await shot(ed, 'celledit');
      });
      c.done();
    },
  },
  {
    name: 'Esc 표 선택 → 칸 클릭 → Tab·Shift+Tab 하고 타자 — 칸을 걸친 선택이 남지 않는다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c, 2, 3);
        // Esc 로 표를 개체 선택한 뒤 칸을 누르면 그 칸 편집으로 들어간다(선택 기준점이 그 자리에 놓인다)
        await press(ed, 'Escape');
        await clickCell(ed, 0, t.para, t.ci, 0);
        await press(ed, 'Tab');
        await typeText(ed, 'x');
        await healthy(ed, c, '클릭 → Tab → 타자');
        await press(ed, 'Escape');
        await clickCell(ed, 0, t.para, t.ci, 4);
        await press(ed, 'Tab', { mods: ['Shift'] });
        await typeText(ed, 'y');
        await healthy(ed, c, '클릭 → Shift+Tab → 타자');
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), ['', 'x', '', 'y', '', ''], '타자가 옮겨 간 칸에 들어갔다');
      });
      c.done();
    },
  },
  {
    name: 'Esc 표 선택 → 칸 클릭 → 줄 추가·안쪽 표 넣기 뒤 Enter·타자',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c, 2, 2);
        await press(ed, 'Escape');
        await clickCell(ed, 0, t.para, t.ci, 0);
        await clickRibbon(ed, 'table:insert-row-above', { tab: '표' });
        await press(ed, 'Enter');
        await typeText(ed, 'r');
        await healthy(ed, c, '칸 클릭 → 줄 추가 → Enter·타자');
        await press(ed, 'Escape');
        await clickCell(ed, 0, t.para, t.ci, 3);
        await insertTableByGrid(ed, 2, 2);
        await typeHangul(ed, '안');
        await healthy(ed, c, '칸 클릭 → 안쪽 표 → 한글');
        const st = await editorState(ed);
        c.eq(st.pos.cellPath?.length, 2, '안쪽 표 안');
      });
      c.done();
    },
  },
];
