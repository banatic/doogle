// 저장(hwp·hwpx) → 다시 열기 — 합친 칸·줄/칸 추가·칸 글자·속성이 그대로인가. 견본 문서 표 편집 뒤 저장도 본다.
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables, tableCells,
  clickRibbon, clickCell, healthy, typeText, typeHangul, press, sleep, docFingerprint, saveAndReopen, openSample,
} from './lib.mjs';

export const tests = [
  {
    name: '합친 칸·줄 추가·한글 글자 표를 hwp·hwpx 로 저장 뒤 다시 열기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await typeText(ed, 'head');
        await press(ed, 'Enter');
        await insertTableByGrid(ed, 3, 4);
        await typeHangul(ed, '가나');
        await press(ed, 'Tab'); await typeText(ed, 'b');
        await press(ed, 'Tab'); await typeText(ed, 'c');
        await press(ed, 'Enter'); await typeText(ed, 'c2');
        // 둘째 줄 두 칸 합치기
        const [t] = await bodyTables(ed);
        await clickCell(ed, 0, t.para, t.ci, 4);
        await press(ed, 'F5');
        await press(ed, 'ArrowRight', { mods: ['Shift'] });
        await press(ed, 'm');
        await typeText(ed, 'M');
        await clickRibbon(ed, 'table:insert-row-below', { tab: '표' });
        await typeText(ed, 'new');
        await healthy(ed, c, '표 편집');
        const fp = await docFingerprint(ed);
        c.ok(fp.length === 1 && fp[0].rows === 4, `편집 뒤 4줄 (${JSON.stringify(fp.map((x) => [x.rows, x.cols]))})`);
        for (const fmt of ['hwp', 'hwpx']) {
          await saveAndReopen(ed, fmt, `save-merged-${fmt}`);
          await healthy(ed, c, `${fmt} 다시 열기`);
          const fp2 = await docFingerprint(ed);
          c.eq(fp2.map((x) => ({ rows: x.rows, cols: x.cols, cells: x.cells })), fp.map((x) => ({ rows: x.rows, cols: x.cols, cells: x.cells })), `${fmt}: 표 구조·글자 같음`);
          // 다시 연 문서에서 편집이 된다
          const [t2] = await bodyTables(ed);
          await clickCell(ed, 0, t2.para, t2.ci, 0);
          await press(ed, 'End');
          await typeText(ed, '!');
          const cells = await tableCells(ed, 0, t2.para, t2.ci);
          c.ok(cells[0].text.endsWith('!'), `${fmt}: 다시 연 표 타자`);
          await press(ed, 'z', { mods: ['Control'] });
        }
      });
      c.done();
    },
  },
  {
    name: '견본(biz_plan.hwp) 표 칸 편집·줄 추가 뒤 저장·다시 열기',
    timeoutMs: 240_000,
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await openSample(ed, 'biz_plan.hwp');
        await healthy(ed, c, '견본 열기', 15000);
        const tables = await bodyTables(ed);
        c.ok(tables.length > 0, `표가 있다 (${tables.length})`);
        if (!tables.length) return;
        const t = tables[0];
        await clickCell(ed, 0, t.para, t.ci, 0);
        const st = await editorState(ed);
        c.ok(st.pos.parentParaIndex !== undefined, '견본 표 칸 클릭');
        await press(ed, 'End');
        await typeText(ed, 'EDIT');
        await clickRibbon(ed, 'table:insert-row-below', { tab: '표' });
        await healthy(ed, c, '견본 표 편집');
        const fp = await docFingerprint(ed);
        for (const fmt of ['hwp', 'hwpx']) {
          await saveAndReopen(ed, fmt, `save-bizplan-${fmt}`);
          await healthy(ed, c, `${fmt} 다시 열기`, 15000);
          const fp2 = await docFingerprint(ed);
          c.eq(fp2.length, fp.length, `${fmt}: 표 수`);
          const a = fp.map((x) => `${x.rows}x${x.cols}`); const b = fp2.map((x) => `${x.rows}x${x.cols}`);
          c.eq(b, a, `${fmt}: 표 크기들`);
          const diff = fp.findIndex((x, i) => JSON.stringify(x.cells) !== JSON.stringify(fp2[i]?.cells));
          c.ok(diff < 0, `${fmt}: 칸 글자 같음${diff >= 0 ? ` (표 ${diff} 다름: ${JSON.stringify(fp[diff].cells.slice(0, 4))} vs ${JSON.stringify(fp2[diff]?.cells.slice(0, 4))})` : ''}`);
        }
      });
      c.done();
    },
  },
];
