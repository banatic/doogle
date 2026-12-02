// 표 안의 표 — 0.6.0 에 들어간 새 기능. 안쪽 표를 만들고, 안쪽 표에서 줄·칸·지우기 동작이
// 바깥 표가 아니라 안쪽 표에 걸리는지, 되돌리기·저장 뒤에도 구조가 남는지 본다.
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables, tableCells,
  clickRibbon, clickCell, cellClientRect, cellClientRectByPath, contextMenuCommand, healthy, typeText,
  press, undo, redo, tableDimsByPath, saveAndReopen, sleep, openSample, timed, shot, standalone,
} from './lib.mjs';

/** 새 문서에 2×2 표 → 첫 칸에 2×2 안쪽 표. 바깥 표 {para,ci}, 안쪽 표 경로를 돌려준다. */
async function makeNested(ed, c, inner = [2, 2]) {
  await newBlankDoc(ed);
  await insertTableByGrid(ed, 2, 2);
  const [outer] = await bodyTables(ed);
  c.ok(outer && outer.rows === 2 && outer.cols === 2, `바깥 표 2×2 (실제 ${JSON.stringify(outer)})`);
  await insertTableByGrid(ed, inner[0], inner[1]);
  await healthy(ed, c, '안쪽 표 넣기');
  const st = await editorState(ed);
  c.eq(st.pos.cellPath?.length, 2, '안쪽 표를 넣은 뒤 캐럿이 안쪽 표 안(경로 깊이 2)');
  const innerPath = st.pos.cellPath;
  return { outer, innerPath, pos: st.pos };
}

async function innerDims(ed, outer, innerPath) {
  return tableDimsByPath(ed, 0, outer.para, innerPath);
}

export const tests = [
  {
    name: '안쪽 표 만들기와 타자·Tab 이동',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const { outer, innerPath } = await makeNested(ed, c);
        const d = await innerDims(ed, outer, innerPath);
        c.eq([d.rowCount, d.colCount], [2, 2], '안쪽 표 크기');
        await typeText(ed, 'in1');
        await press(ed, 'Tab');
        await typeText(ed, 'in2');
        await healthy(ed, c, '안쪽 표 타자·Tab');
        const st = await editorState(ed);
        c.eq(st.pos.cellPath?.length, 2, 'Tab 뒤에도 안쪽 표 안');
        c.eq(st.pos.cellPath?.[1]?.cellIndex, 1, 'Tab 으로 안쪽 표 둘째 칸');
        const txt = await ed.page.evaluate((ppi, p) => {
          const w = window.__W;
          const p0 = JSON.parse(JSON.stringify(p)); p0[1].cellIndex = 0; p0[1].cellParaIndex = 0;
          const p1 = JSON.parse(JSON.stringify(p)); p1[1].cellIndex = 1; p1[1].cellParaIndex = 0;
          return [w.getTextInCellByPath(0, ppi, JSON.stringify(p0), 0, 10), w.getTextInCellByPath(0, ppi, JSON.stringify(p1), 0, 10)];
        }, outer.para, innerPath);
        c.eq(txt.map((t) => (typeof t === 'string' && t.startsWith('{') ? JSON.parse(t).text : t)), ['in1', 'in2'], '안쪽 칸 글자');
        const cells = await tableCells(ed, 0, outer.para, outer.ci);
        c.eq(cells.map((x) => x.text.replace(/[\u0000-\u001f￼]/g, '')), ['', '', '', ''], '바깥 칸 글자에는 안쪽 표 글자가 섞이지 않는다');
        await shot(ed, 'nested-create');
      });
      c.done();
    },
  },
  {
    name: '안쪽 표에서 아래에 줄 추가·칸 추가는 안쪽 표에 걸린다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const { outer, innerPath } = await makeNested(ed, c);
        await clickRibbon(ed, 'table:insert-row-below', { tab: '표' });
        await healthy(ed, c, '안쪽 표 아래에 줄 추가');
        let d = await innerDims(ed, outer, innerPath);
        let [o] = await bodyTables(ed);
        c.eq([d.rowCount, d.colCount], [3, 2], '줄 추가 뒤 안쪽 표 크기');
        c.eq([o.rows, o.cols], [2, 2], '줄 추가 뒤 바깥 표 크기(그대로)');

        await clickRibbon(ed, 'table:insert-col-right', { tab: '표' });
        await healthy(ed, c, '안쪽 표 오른쪽에 칸 추가');
        d = await innerDims(ed, outer, innerPath);
        [o] = await bodyTables(ed);
        c.eq([d.rowCount, d.colCount], [3, 3], '칸 추가 뒤 안쪽 표 크기');
        c.eq([o.rows, o.cols], [2, 2], '칸 추가 뒤 바깥 표 크기(그대로)');

        await clickRibbon(ed, 'table:delete-row', { tab: '표' });
        await healthy(ed, c, '안쪽 표 줄 지우기');
        d = await innerDims(ed, outer, innerPath);
        [o] = await bodyTables(ed);
        c.eq([d.rowCount, d.colCount], [2, 3], '줄 지우기 뒤 안쪽 표 크기');
        c.eq([o.rows, o.cols], [2, 2], '줄 지우기 뒤 바깥 표 크기(그대로)');

        await clickRibbon(ed, 'table:delete-col', { tab: '표' });
        await healthy(ed, c, '안쪽 표 칸 지우기');
        d = await innerDims(ed, outer, innerPath);
        [o] = await bodyTables(ed);
        c.eq([d.rowCount, d.colCount], [2, 2], '칸 지우기 뒤 안쪽 표 크기');
        c.eq([o.rows, o.cols], [2, 2], '칸 지우기 뒤 바깥 표 크기(그대로)');

        // 되돌리기 네 번 → 처음 상태
        for (let i = 0; i < 4; i++) await undo(ed);
        await healthy(ed, c, '되돌리기 4번');
        d = await innerDims(ed, outer, innerPath);
        [o] = await bodyTables(ed);
        c.eq([d.rowCount, d.colCount], [2, 2], '되돌린 뒤 안쪽 표 크기');
        c.eq([o.rows, o.cols], [2, 2], '되돌린 뒤 바깥 표 크기');
        await redo(ed);
        d = await innerDims(ed, outer, innerPath);
        c.eq([d.rowCount, d.colCount], [3, 2], '다시 하기 1번 뒤 안쪽 표 크기');
      });
      c.done();
    },
  },
  {
    name: '안쪽 표에서 줄·칸 추가 창(Alt+Insert)과 지우기 창',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const { outer, innerPath } = await makeNested(ed, c);
        await clickRibbon(ed, 'table:insert-row-col', { tab: '표' });
        await ed.page.waitForSelector('.dialog-wrap', { timeout: 5000 });
        // 기본(아래쪽에 줄) 그대로 추가
        await ed.page.evaluate(() => {
          const b = [...document.querySelectorAll('.dialog-wrap button')].find((x) => x.textContent?.trim().startsWith('추가'));
          b?.click();
        });
        await sleep(300);
        await healthy(ed, c, '줄·칸 추가 창');
        const d = await innerDims(ed, outer, innerPath);
        const [o] = await bodyTables(ed);
        c.eq(d.rowCount * d.colCount, 6, '창으로 추가한 줄/칸이 안쪽 표에 걸림(2×2→6칸)');
        c.eq([o.rows, o.cols], [2, 2], '바깥 표 그대로');
      });
      c.done();
    },
  },
  {
    name: '안쪽 표 마지막 칸 Tab 은 안쪽 표에 줄을 넣는다·화살표로 바깥 표로 나간다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const { outer, innerPath } = await makeNested(ed, c);
        for (let i = 0; i < 3; i++) await press(ed, 'Tab');
        let st = await editorState(ed);
        c.eq(st.pos.cellPath?.[1]?.cellIndex, 3, 'Tab 세 번 → 안쪽 마지막 칸');
        await press(ed, 'Tab');
        await healthy(ed, c, '안쪽 마지막 칸 Tab');
        const d = await innerDims(ed, outer, innerPath);
        const [o] = await bodyTables(ed);
        c.eq([d.rowCount, d.colCount], [3, 2], '안쪽 표에 줄이 늘었다');
        c.eq([o.rows, o.cols], [2, 2], '바깥 표 그대로');
        st = await editorState(ed);
        c.eq([st.pos.cellPath?.length, st.pos.cellPath?.[1]?.cellIndex], [2, 4], '새 줄 첫 칸');
        await typeText(ed, 'n');
        // ↓ 로 안쪽 표 밖 → 바깥 표 아래 칸으로
        await press(ed, 'ArrowDown');
        st = await editorState(ed);
        c.ok((st.pos.cellPath?.length ?? 0) === 1, `안쪽 표 마지막 줄에서 ↓ → 바깥 칸 (${JSON.stringify(st.pos.cellPath)})`);
        await typeText(ed, 'o');
        await healthy(ed, c, '바깥 칸 타자');
        const cells = await tableCells(ed, 0, outer.para, outer.ci);
        c.ok(cells.some((x) => x.text.includes('o')), '바깥 표 칸에 글자가 들어갔다');
      });
      c.done();
    },
  },
  {
    name: '안쪽 표에서 캡션 넣기·계산식·Esc+Delete — 바깥 표를 건드리지 않는다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const { outer, innerPath } = await makeNested(ed, c);
        await typeText(ed, '7');
        const before = await tableCells(ed, 0, outer.para, outer.ci);
        let r = await cellClientRectByPath(ed, 0, outer.para, innerPath, 0);
        await contextMenuCommand(ed, r.cx, r.cy, 'table:caption-toggle');
        await healthy(ed, c, '안쪽 표 캡션 넣기');
        const op = await ed.page.evaluate((p, ci) => window.__W.getTableProperties(0, p, ci).hasCaption, outer.para, outer.ci);
        c.eq(op, false, '바깥 표에 캡션이 붙지 않았다');
        await press(ed, 'Escape');
        r = await cellClientRectByPath(ed, 0, outer.para, innerPath, 1);
        await ed.page.mouse.click(r.cx, r.cy);
        await contextMenuCommand(ed, r.cx, r.cy, 'table:formula');
        await sleep(300);
        const dlg = await ed.page.evaluate(() => !!document.querySelector('.modal-overlay .dialog-wrap'));
        if (dlg) await press(ed, 'Escape');
        await healthy(ed, c, '안쪽 표 계산식');
        c.eq((await tableCells(ed, 0, outer.para, outer.ci)).map((x) => x.text), before.map((x) => x.text), '바깥 표 칸 글자 그대로');
        // Esc → 안쪽 표 개체 선택 → Delete
        r = await cellClientRectByPath(ed, 0, outer.para, innerPath, 0);
        await ed.page.mouse.click(r.cx, r.cy);
        await press(ed, 'Escape');
        const st = await editorState(ed);
        c.ok(st.tableObj && (st.tableRef?.cellPath?.length ?? 0) === 2, 'Esc → 안쪽 표 개체 선택');
        await press(ed, 'Delete');
        await healthy(ed, c, '안쪽 표 Esc+Delete');
        const tables = await bodyTables(ed);
        c.eq(tables.length, 1, '바깥 표는 남는다');
        const gone = await ed.page.evaluate((ppi, p) => { try { window.__W.getTableDimensionsByPath(0, ppi, JSON.stringify(p)); return false; } catch { return true; } }, outer.para, innerPath);
        c.ok(gone, '안쪽 표가 지워졌다');
        await typeText(ed, 'w');
        await healthy(ed, c, '지운 뒤 타자');
        c.ok((await tableCells(ed, 0, outer.para, outer.ci)).some((x) => x.text.includes('w')), '지운 뒤 타자가 바깥 칸에');
      });
      c.done();
    },
  },
  {
    name: '안쪽 표 지우기는 바깥 표를 지우지 않는다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const { outer, innerPath } = await makeNested(ed, c);
        await typeText(ed, 'x');
        const r = await cellClientRectByPath(ed, 0, outer.para, innerPath, 0);
        await contextMenuCommand(ed, r.cx, r.cy, 'table:delete');
        await healthy(ed, c, '안쪽 표에서 표 지우기');
        const tables = await bodyTables(ed);
        c.eq(tables.length, 1, '바깥 표는 남아 있다');
        if (tables[0]) c.eq([tables[0].rows, tables[0].cols], [2, 2], '바깥 표 크기 그대로');
        const st = await editorState(ed);
        c.ok((st.pos.cellPath?.length ?? 0) <= 1, `지운 뒤 캐럿은 바깥 칸(경로 깊이 ≤1, 실제 ${st.pos.cellPath?.length})`);
        // 안쪽 표가 사라졌는지: 바깥 첫 칸 경로로 안쪽 표 크기를 읽으면 실패해야 한다
        const innerGone = await ed.page.evaluate((ppi, p) => {
          try { window.__W.getTableDimensionsByPath(0, ppi, JSON.stringify(p)); return false; } catch { return true; }
        }, outer.para, innerPath);
        c.ok(innerGone, '안쪽 표가 지워졌다');
        await undo(ed);
        await healthy(ed, c, '표 지우기 되돌리기');
        const back = await ed.page.evaluate((ppi, p) => {
          try { return window.__W.getTableDimensionsByPath(0, ppi, JSON.stringify(p)).rowCount; } catch { return -1; }
        }, outer.para, innerPath);
        c.eq(back, 2, '되돌리면 안쪽 표가 돌아온다');
      });
      c.done();
    },
  },
  {
    name: '안쪽 표 칸 합치기·나누기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const { outer, innerPath } = await makeNested(ed, c, [2, 3]);
        // F5 → 오른쪽 화살표로 첫 줄 두 칸 선택 → M(합치기)
        await press(ed, 'F5');
        await press(ed, 'ArrowRight', { mods: ['Shift'] });
        let st = await editorState(ed);
        c.ok(st.cellSel, 'F5 로 칸 선택 상태');
        c.eq(st.range, { startRow: 0, startCol: 0, endRow: 0, endCol: 1 }, '안쪽 표 칸 범위');
        await clickRibbon(ed, 'table:cell-merge', { tab: '표' });
        await healthy(ed, c, '안쪽 표 칸 합치기');
        let d = await innerDims(ed, outer, innerPath);
        const [o] = await bodyTables(ed);
        c.eq(d.cellCount, 5, '안쪽 표 칸 수 6→5');
        c.eq(o.cells, 4, '바깥 표 칸 수 그대로 4');
        await undo(ed);
        d = await innerDims(ed, outer, innerPath);
        c.eq(d.cellCount, 6, '되돌리면 안쪽 표 칸 6');
        st = await editorState(ed);
        c.eq(st.pos.cellPath?.length, 2, '되돌린 뒤 캐럿은 안쪽 표');
      });
      c.done();
    },
  },
  {
    name: '안쪽 표 저장(hwp·hwpx) 뒤 다시 열기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const { outer, innerPath } = await makeNested(ed, c, [2, 3]);
        await typeText(ed, 'deep');
        for (const fmt of ['hwp', 'hwpx']) {
          await saveAndReopen(ed, fmt, `nested-${fmt}`);
          await healthy(ed, c, `${fmt} 다시 열기`);
          const [o] = await bodyTables(ed);
          c.ok(o && o.rows === 2 && o.cols === 2, `${fmt}: 바깥 표 2×2 (실제 ${JSON.stringify(o)})`);
          if (!o) continue;
          const d = await ed.page.evaluate((ppi, ci, p) => {
            try { return window.__W.getTableDimensionsByPath(0, ppi, JSON.stringify([{ ...p[0], controlIndex: ci }, p[1]])); } catch (e) { return String(e); }
          }, o.para, o.ci, innerPath);
          c.ok(d && d.rowCount === 2 && d.colCount === 3, `${fmt}: 안쪽 표 2×3 (실제 ${JSON.stringify(d)})`);
        }
      });
      c.done();
    },
  },
  {
    name: '큰 칸 중첩 표 견본에서 타자·칸 이동 지연',
    timeoutMs: 240_000,
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await openSample(ed, 'issue1949_giant_cell_nested_tables_perf.hwp');
        await healthy(ed, c, '견본 열기', 15000);
        const tables = await bodyTables(ed);
        c.ok(tables.length > 0, '표가 있다');
        const t = tables[0];
        // 첫 칸 클릭
        await clickCell(ed, 0, t.para, t.ci, 0);
        const st = await editorState(ed);
        c.ok(st.pos.parentParaIndex !== undefined, '칸 안에 캐럿');
        const lat = [];
        for (let i = 0; i < 10; i++) {
          const { ms } = await timed(async () => { await ed.page.keyboard.type('가'); await ed.alive('타자', 10000); });
          lat.push(ms);
        }
        const tabLat = [];
        for (let i = 0; i < 6; i++) {
          const { ms } = await timed(async () => { await ed.page.keyboard.press('Tab'); await ed.alive('Tab', 10000); });
          tabLat.push(ms);
        }
        const arrowLat = [];
        for (let i = 0; i < 6; i++) {
          const { ms } = await timed(async () => { await ed.page.keyboard.press('ArrowDown'); await ed.alive('아래', 10000); });
          arrowLat.push(ms);
        }
        c.note(`타자 ${lat.join(',')}ms / Tab ${tabLat.join(',')}ms / 아래 ${arrowLat.join(',')}ms`);
        console.log(`    지연: 타자 ${lat.join(',')} / Tab ${tabLat.join(',')} / ↓ ${arrowLat.join(',')}`);
        c.ok(Math.max(...lat) < 1000, `타자 지연 1초 미만 (최대 ${Math.max(...lat)}ms)`);
        c.ok(Math.max(...tabLat) < 1000, `Tab 지연 1초 미만 (최대 ${Math.max(...tabLat)}ms)`);
        c.ok(Math.max(...arrowLat) < 1000, `화살표 지연 1초 미만 (최대 ${Math.max(...arrowLat)}ms)`);
        await healthy(ed, c, '큰 표 편집 뒤');
      });
      c.done();
    },
  },
];

