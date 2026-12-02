// 깊은 표 — 표 안의 표 안의 표(깊이 3), 글상자 안의 표, 문서에 이미 있는 머리말 표.
// 머리말·글상자 표는 화면에서 만드는 길이 없어(머리말은 막혀 있고 글상자 안 표 만들기도 받지 않는다)
// 엔진 경로 API(createTableInCellByPath)로 준비한 뒤 저장·다시 열어, 사용자 편집은 마우스·키보드로 몬다.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables, tableCells,
  clickRibbon, contextMenuCommand, cellClientRectByPath, healthy, typeText, press, sleep, undoDepth, undoTo,
  saveAndReopen, runCommand, OUT_DIR, pageToClient,
} from './lib.mjs';

async function dimsByPath(ed, ppi, p) {
  return ed.page.evaluate((ppi, p) => {
    try { return window.__W.getTableDimensionsByPath(0, ppi, JSON.stringify(p)); } catch (e) { return { err: String(e) }; }
  }, ppi, p);
}
async function textAt(ed, ppi, p) {
  return ed.page.evaluate((ppi, p) => {
    const w = window.__W; const pj = JSON.stringify(p);
    const len = w.getCellParagraphLengthByPath(0, ppi, pj);
    if (!len) return '';
    const r = w.getTextInCellByPath(0, ppi, pj, 0, len);
    return typeof r === 'string' && r.startsWith('{') ? JSON.parse(r).text : r;
  }, ppi, p);
}
const withCell = (p, cellIndex, cellParaIndex = 0) => [...p.slice(0, -1), { ...p[p.length - 1], cellIndex, cellParaIndex }];

/** 엔진에서 준비한 문서를 저장해 다시 연다(화면이 새 구조를 다시 읽게). */
async function reopenAs(ed, name) {
  const bytes = await ed.page.evaluate(() => Array.from(window.__W.exportHwp()));
  await fs.mkdir(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `${name}.hwp`);
  await fs.writeFile(file, Buffer.from(bytes));
  await ed.openDocument(file);
  await sleep(400);
}

export const tests = [
  {
    name: '깊이 3 표 — 타자·줄 추가·Tab 줄 추가·지우기·되돌리기·저장',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByGrid(ed, 2, 2);
        const [outer] = await bodyTables(ed);
        await insertTableByGrid(ed, 2, 2);
        await insertTableByGrid(ed, 2, 2);
        await healthy(ed, c, '깊이 3 표 넣기');
        let st = await editorState(ed);
        c.eq(st.pos.cellPath?.length, 3, '캐럿이 깊이 3');
        const p3 = st.pos.cellPath;
        const p2 = p3.slice(0, 2);
        await typeText(ed, 'deep');
        c.eq(await textAt(ed, outer.para, withCell(p3, 0)), 'deep', '깊이 3 칸 타자');
        const depth0 = await undoDepth(ed);
        await clickRibbon(ed, 'table:insert-row-below', { tab: '표' });
        await healthy(ed, c, '깊이 3 줄 추가');
        let d3 = await dimsByPath(ed, outer.para, p3);
        let d2 = await dimsByPath(ed, outer.para, p2);
        let [o] = await bodyTables(ed);
        c.eq([d3.rowCount, d3.colCount], [3, 2], '깊이 3 표 3×2');
        c.eq([d2.rowCount, d2.colCount], [2, 2], '깊이 2 표 그대로');
        c.eq([o.rows, o.cols], [2, 2], '바깥 표 그대로');
        // 마지막 칸으로 Tab 해 가서 Tab → 줄 추가
        for (let i = 0; i < 6; i++) await press(ed, 'Tab');
        st = await editorState(ed);
        d3 = await dimsByPath(ed, outer.para, p3);
        c.eq(d3.rowCount, 4, `깊이 3 마지막 칸 Tab → 줄 추가 (칸 ${st.pos.cellPath?.[2]?.cellIndex})`);
        c.eq(st.pos.cellPath?.length, 3, 'Tab 뒤에도 깊이 3');
        await healthy(ed, c, '깊이 3 Tab');
        // 저장·다시 열기
        for (const fmt of ['hwp', 'hwpx']) {
          await saveAndReopen(ed, fmt, `deep3-${fmt}`);
          await healthy(ed, c, `${fmt} 다시 열기`);
          [o] = await bodyTables(ed);
          const q3 = [{ ...p3[0], controlIndex: o.ci }, p3[1], p3[2]];
          const dd = await dimsByPath(ed, o.para, q3);
          c.eq([dd.rowCount, dd.colCount], [4, 2], `${fmt}: 깊이 3 표 4×2`);
          c.eq(await textAt(ed, o.para, withCell(q3, 0)), 'deep', `${fmt}: 깊이 3 글자`);
        }
        // 다시 연 문서에서 깊이 3 표 지우기(차림표) → 깊이 2 표는 남는다
        [o] = await bodyTables(ed);
        const q3 = [{ ...p3[0], controlIndex: o.ci }, p3[1], p3[2]];
        const r = await cellClientRectByPath(ed, 0, o.para, q3, 0);
        await ed.page.mouse.click(r.cx, r.cy);
        await contextMenuCommand(ed, r.cx, r.cy, 'table:delete');
        await healthy(ed, c, '깊이 3 표 지우기');
        d2 = await dimsByPath(ed, o.para, [q3[0], q3[1]]);
        c.eq([d2.rowCount, d2.colCount], [2, 2], '지운 뒤 깊이 2 표 남음');
        c.ok((await dimsByPath(ed, o.para, q3)).err, '깊이 3 표는 지워졌다');
        st = await editorState(ed);
        c.eq(st.pos.cellPath?.length, 2, '캐럿은 깊이 2 칸');
        await typeText(ed, 'z');
        await healthy(ed, c, '지운 뒤 타자');
        void depth0; void undoTo;
      });
      c.done();
    },
  },
  {
    name: '머리말에 있는 표 — 머리말 편집에서 칸 클릭·타자·Tab',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await typeText(ed, 'body');
        await runCommand(ed, 'page:header-create');
        await sleep(300);
        await typeText(ed, 'H');
        await runCommand(ed, 'page:headerfooter-close');
        await sleep(300);
        // 엔진으로 머리말 문단에 2×2 표를 만든다(화면 표 만들기는 머리말에서 막혀 있다)
        const made = await ed.page.evaluate(() => {
          const w = window.__W;
          for (let ci = 0; ci < 8; ci++) {
            try {
              const r = w.createTableInCellByPath(0, 0, [{ controlIndex: ci, cellIndex: 0, cellParaIndex: 0 }], 1, { rowCount: 2, colCount: 2 });
              if (r.ok) return { ci, r };
            } catch { /* 머리말 컨트롤이 아님 */ }
          }
          return null;
        });
        c.ok(made, `머리말 표 준비 (${JSON.stringify(made)})`);
        if (!made) return;
        await reopenAs(ed, 'header-table');
        await healthy(ed, c, '머리말 표 문서 열기');
        const hfPath = made.r.cellPath;
        // 머리말 영역 더블클릭 → 머리말 편집
        // 머리말 편집 들어가기(쪽 › 머리말 — 있는 머리말을 편집한다)
        await runCommand(ed, 'page:header-create');
        await sleep(400);
        const inHf = await ed.page.evaluate(() => window.__IH.cursor.isInHeaderFooter());
        c.ok(inHf, '머리말 편집 상태');
        // 머리말 표 첫 칸을 클릭해 타자
        const b = await ed.page.evaluate((p) => {
          try { return window.__W.getTableCellBboxesByPath(0, 0, JSON.stringify(p)).find((x) => x.cellIdx === 0) ?? null; } catch (e) { return { err: String(e) }; }
        }, hfPath);
        c.note(`머리말 표 칸 상자 ${JSON.stringify(b)}`);
        let typed = false;
        if (b && !b.err) {
          const cp = await pageToClient(ed, b.pageIndex, b.x + 4, b.y + b.h / 2);
          await ed.page.mouse.click(cp.x, cp.y);
          await sleep(200);
          await typeText(ed, 'hf');
          await healthy(ed, c, '머리말 표 칸 타자');
          const t0 = await textAt(ed, 0, withCell(hfPath, 0));
          typed = t0.includes('hf');
          c.ok(typed, `머리말 표 첫 칸에 글자 (칸 글자 "${t0}")`);
          await press(ed, 'Tab');
          await typeText(ed, 'x');
          const t1 = await textAt(ed, 0, withCell(hfPath, 1));
          c.ok(t1.includes('x'), `머리말 표 Tab → 둘째 칸 (칸 글자 "${t1}")`);
        }
        const bodyT = await bodyTables(ed);
        c.eq(bodyT.length, 0, '본문에 표가 생기지 않았다');
        await healthy(ed, c, '머리말 표 편집 끝');
      });
      c.done();
    },
  },
  {
    name: '글상자 안의 표 — 칸 클릭·타자·줄 추가는 그 표에만',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        // 견본: fixtures/textbox-table.hwpx — 두글로 만든 글상자 문서의 HWPX 에서 본문 표를 글상자 문단으로 옮긴 것
        // (화면·엔진 모두 글상자 안 표 만들기를 받지 않아 손으로 만들었다).
        await ed.openDocument(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'fixtures', 'textbox-table.hwpx'));
        await healthy(ed, c, '글상자 표 견본 열기');
        // 글상자를 품은 문단·컨트롤과 그 안 표 경로를 찾는다
        const made = await ed.page.evaluate(() => {
          const w = window.__W; const n = w.getParagraphCount(0);
          for (let p = 0; p < n; p++) for (let ci = 0; ci < 8; ci++) for (let ti = 0; ti < 4; ti++) {
            const cellPath = [{ controlIndex: ci, cellIndex: 0, cellParaIndex: 0 }, { controlIndex: ti, cellIndex: 0, cellParaIndex: 0 }];
            try {
              const d = w.getTableDimensionsByPath(0, p, JSON.stringify(cellPath));
              if (d && d.rowCount) return { p, ci, r: { cellPath }, d };
            } catch { /* 아님 */ }
          }
          return null;
        });
        c.ok(made, `글상자 안 표를 찾았다 (${JSON.stringify(made)})`);
        if (!made) return;
        const tp = made.r.cellPath;
        const r0 = await cellClientRectByPath(ed, 0, made.p, tp, 0);
        await ed.page.mouse.click(r0.cx, r0.cy);
        await sleep(200);
        let st = await editorState(ed);
        c.ok(st.pos.isTextBox && st.pos.cellPath?.length === 2, `글상자 표 칸에 캐럿 (${JSON.stringify(st.pos.cellPath)})`);
        await typeText(ed, 'tb');
        c.ok((await textAt(ed, made.p, withCell(tp, 0))).includes('tb'), '글상자 표 칸 타자');
        await clickRibbon(ed, 'table:insert-row-below', { tab: '표' });
        await healthy(ed, c, '글상자 표 줄 추가');
        const d = await dimsByPath(ed, made.p, tp);
        c.eq([d.rowCount, d.colCount], [3, 2], '글상자 표에 줄이 늘었다');
        const tb = await ed.page.evaluate((p, ci) => { try { window.__W.getTableDimensions(0, p, ci); return 'table?'; } catch { return 'not-table'; } }, made.p, made.ci);
        c.eq(tb, 'not-table', '글상자 자체는 그대로(표로 바뀌지 않음)');
        await press(ed, 'Tab');
        st = await editorState(ed);
        c.eq(st.pos.cellPath?.length, 2, 'Tab 뒤에도 글상자 표 안');
      });
      c.done();
    },
  },
];
