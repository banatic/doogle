// 표를 낀 복사·잘라내기·붙여 넣기 — 칸 범위(F5 블록), 표 통째(Esc 개체 선택).
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables, tableCells,
  clickCell, healthy, typeText, press, undo, sleep, undoDepth, undoTo,
} from './lib.mjs';

const texts = (cells) => cells.map((x) => x.text);

async function setup(ed, c) {
  await newBlankDoc(ed);
  await insertTableByGrid(ed, 3, 3);
  for (const ch of 'abcdefghi') { await typeText(ed, ch); if (ch !== 'i') await press(ed, 'Tab'); }
  const [t] = await bodyTables(ed);
  c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), [...'abcdefghi'], '준비: 칸 글자');
  return t;
}

export const tests = [
  {
    name: '칸 범위 복사(F5 블록 Ctrl+C) → 다른 칸에 붙여 넣기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        const depth0 = await undoDepth(ed);
        // 먼저 다른 글자('e')를 복사해 둔다 — 칸 블록 복사가 클립보드를 바꾸지 못하면 이 묵은 글자가 붙는다
        await clickCell(ed, 0, t.para, t.ci, 4);
        await press(ed, 'End');
        await press(ed, 'Home', { mods: ['Shift'] });
        await press(ed, 'c', { mods: ['Control'] });
        await clickCell(ed, 0, t.para, t.ci, 0);
        await press(ed, 'F5');
        await press(ed, 'ArrowRight', { mods: ['Shift'] });
        const st = await editorState(ed);
        c.eq(st.range, { startRow: 0, startCol: 0, endRow: 0, endCol: 1 }, '두 칸 범위');
        await press(ed, 'c', { mods: ['Control'] });
        await healthy(ed, c, '칸 범위 복사');
        await press(ed, 'Escape');
        await clickCell(ed, 0, t.para, t.ci, 7); // h
        await press(ed, 'v', { mods: ['Control'] });
        await sleep(400);
        await healthy(ed, c, '칸 범위 붙여 넣기');
        const after = texts(await tableCells(ed, 0, t.para, t.ci));
        const [d] = await bodyTables(ed);
        c.note(`붙인 뒤 ${JSON.stringify(after)} / ${d.rows}×${d.cols}`);
        // 한컴: 칸 블록을 칸에 붙이면 그 칸부터 칸 단위로 덮어쓴다(h→a, i→b)
        c.ok(!after.some((x, i) => i !== 4 && x.includes('e')), `묵은 클립보드 글자('e')가 붙지 않았다 (${JSON.stringify(after)})`);
        c.eq(after, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'a', 'b'], '한컴처럼 붙인 칸부터 칸 단위로 덮어쓴다(h→a, i→b)');
        c.ok(d.rows === 3 && d.cols === 3, `표 크기 그대로 3×3 (실제 ${d.rows}×${d.cols})`);
        await undoTo(ed, depth0);
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), [...'abcdefghi'], '되돌리면 원래대로');
      });
      c.done();
    },
  },
  {
    name: '표 통째 복사(Esc → Ctrl+C) → 문서 끝에 붙여 넣기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        const depth0 = await undoDepth(ed);
        await press(ed, 'Escape');
        c.ok((await editorState(ed)).tableObj, 'Esc → 표 개체 선택');
        await press(ed, 'c', { mods: ['Control'] });
        await sleep(300);
        await healthy(ed, c, '표 복사');
        await press(ed, 'Escape');
        await press(ed, 'End', { mods: ['Control'] });
        await press(ed, 'Enter');
        await press(ed, 'v', { mods: ['Control'] });
        await sleep(500);
        await healthy(ed, c, '표 붙여 넣기');
        const tables = await bodyTables(ed);
        c.eq(tables.length, 2, '표가 둘');
        if (tables[1]) c.eq(texts(await tableCells(ed, 0, tables[1].para, tables[1].ci)), [...'abcdefghi'], '붙인 표 글자');
        // 붙인 표 칸에 타자
        if (tables[1]) {
          await clickCell(ed, 0, tables[1].para, tables[1].ci, 4);
          await typeText(ed, 'X');
          const cells = texts(await tableCells(ed, 0, tables[1].para, tables[1].ci));
          c.ok(cells[4].includes('X'), '붙인 표 칸 타자');
          const orig = texts(await tableCells(ed, 0, t.para, t.ci));
          c.eq(orig, [...'abcdefghi'], '원래 표는 그대로');
        }
        await undoTo(ed, depth0);
        c.eq((await bodyTables(ed)).length, 1, '되돌리면 표 하나');
      });
      c.done();
    },
  },
  {
    name: '표 잘라내기(Esc → Ctrl+X) → 붙여 넣기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await setup(ed, c);
        await press(ed, 'Escape');
        await press(ed, 'x', { mods: ['Control'] });
        await sleep(500);
        await healthy(ed, c, '표 잘라내기');
        c.eq((await bodyTables(ed)).length, 0, '잘라내면 표가 없다');
        const st = await editorState(ed);
        c.ok(!st.tableObj, '잘라낸 뒤 개체 선택 풀림');
        await press(ed, 'v', { mods: ['Control'] });
        await sleep(500);
        await healthy(ed, c, '잘라낸 표 붙여 넣기');
        const tables = await bodyTables(ed);
        c.eq(tables.length, 1, '붙이면 표가 돌아온다');
        if (tables[0]) c.eq(texts(await tableCells(ed, 0, tables[0].para, tables[0].ci)), [...'abcdefghi'], '붙인 표 글자');
      });
      c.done();
    },
  },
  {
    name: '칸 안 글자 복사 → 본문에 붙여 넣기, 본문 글자 → 칸에 붙여 넣기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        await clickCell(ed, 0, t.para, t.ci, 4);
        await press(ed, 'End');
        await press(ed, 'Home', { mods: ['Shift'] });
        await press(ed, 'c', { mods: ['Control'] });
        await press(ed, 'End', { mods: ['Control'] });
        await press(ed, 'Enter');
        await typeText(ed, 'body:');
        await press(ed, 'v', { mods: ['Control'] });
        await sleep(400);
        await healthy(ed, c, '칸 글자 → 본문');
        const last = await ed.page.evaluate(() => {
          const w = window.__W; const n = w.getParagraphCount(0);
          for (let p = n - 1; p >= 0; p--) { const len = w.getParagraphLength(0, p); if (len) { const r = w.getTextRange(0, p, 0, len); return typeof r === 'string' && r.startsWith('{') ? JSON.parse(r).text : r; } }
          return '';
        });
        c.ok(String(last).includes('body:e'), `본문에 붙었다 (${last})`);
        // 본문 'body:' 고르고 복사 → 칸 2 에 붙이기
        await press(ed, 'Home');
        await press(ed, 'ArrowRight', { times: 5, mods: ['Shift'] });
        await press(ed, 'c', { mods: ['Control'] });
        await clickCell(ed, 0, t.para, t.ci, 2);
        await press(ed, 'End');
        await press(ed, 'v', { mods: ['Control'] });
        await sleep(400);
        await healthy(ed, c, '본문 글자 → 칸');
        const cells = texts(await tableCells(ed, 0, t.para, t.ci));
        c.eq(cells[2], 'cbody:', '칸에 붙었다');
        const [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [3, 3], '표 구조 그대로');
      });
      c.done();
    },
  },
  {
    name: '표를 낀 본문 블록 복사 → 붙여 넣기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await typeText(ed, 'top');
        await press(ed, 'Enter');
        await insertTableByGrid(ed, 2, 2);
        await typeText(ed, 'x');
        await press(ed, 'End', { mods: ['Control'] });
        await typeText(ed, 'end');
        // 문서 처음부터 끝까지 Shift+Ctrl+End
        await press(ed, 'Home', { mods: ['Control'] });
        await press(ed, 'End', { mods: ['Control', 'Shift'] });
        await press(ed, 'c', { mods: ['Control'] });
        await sleep(300);
        await healthy(ed, c, '표 낀 블록 복사');
        await press(ed, 'End', { mods: ['Control'] });
        await press(ed, 'Enter');
        await press(ed, 'v', { mods: ['Control'] });
        await sleep(600);
        await healthy(ed, c, '표 낀 블록 붙여 넣기');
        const tables = await bodyTables(ed);
        c.eq(tables.length, 2, '붙인 뒤 표 둘');
        if (tables[1]) c.eq(texts(await tableCells(ed, 0, tables[1].para, tables[1].ci)), ['x', '', '', ''], '붙인 표 글자');
      });
      c.done();
    },
  },
  {
    name: '칸 범위 잘라내기(F5 블록 Ctrl+X) → 다른 칸에 붙여 넣기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        const depth0 = await undoDepth(ed);
        await clickCell(ed, 0, t.para, t.ci, 0);
        await press(ed, 'F5');
        await press(ed, 'ArrowDown', { mods: ['Shift'] });
        await press(ed, 'x', { mods: ['Control'] });
        await sleep(300);
        await healthy(ed, c, '칸 범위 잘라내기');
        let cells = texts(await tableCells(ed, 0, t.para, t.ci));
        c.eq(cells, ['', 'b', 'c', '', 'e', 'f', 'g', 'h', 'i'], '잘라낸 칸이 비었다');
        await press(ed, 'Escape');
        await clickCell(ed, 0, t.para, t.ci, 2);
        await press(ed, 'v', { mods: ['Control'] });
        await sleep(400);
        await healthy(ed, c, '잘라낸 칸 붙여 넣기');
        cells = texts(await tableCells(ed, 0, t.para, t.ci));
        c.eq(cells, ['', 'b', 'a', '', 'e', 'd', 'g', 'h', 'i'], '셋째 칸 열에 a·d 가 붙었다');
        const [d] = await bodyTables(ed);
        c.eq([d.rows, d.cols], [3, 3], '표 구조 그대로');
        await undoTo(ed, depth0);
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), [...'abcdefghi'], '되돌리면 처음');
      });
      c.done();
    },
  },
  {
    name: '칸 범위 복사 → 본문에 붙여 넣기(묵은 클립보드가 아니라 그 칸들)',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const t = await setup(ed, c);
        // 묵은 내부 복사본: 칸 e 글자
        await clickCell(ed, 0, t.para, t.ci, 4);
        await press(ed, 'End');
        await press(ed, 'Home', { mods: ['Shift'] });
        await press(ed, 'c', { mods: ['Control'] });
        await clickCell(ed, 0, t.para, t.ci, 0);
        await press(ed, 'F5');
        await press(ed, 'ArrowRight', { mods: ['Shift'] });
        await press(ed, 'c', { mods: ['Control'] });
        await press(ed, 'Escape');
        await press(ed, 'End', { mods: ['Control'] });
        await press(ed, 'Enter');
        await press(ed, 'v', { mods: ['Control'] });
        await sleep(500);
        await healthy(ed, c, '칸 블록 본문 붙여 넣기');
        const fp = await ed.page.evaluate(() => {
          const w = window.__W; const n = w.getParagraphCount(0); const out = [];
          for (let p = 0; p < n; p++) { const len = w.getParagraphLength(0, p); if (len) { const r = w.getTextRange(0, p, 0, len); out.push(typeof r === 'string' && r.startsWith('{') ? JSON.parse(r).text : r); } }
          return out;
        });
        const tables = await bodyTables(ed);
        const pasted = tables.length > 1 ? texts(await tableCells(ed, 0, tables[1].para, tables[1].ci)) : [];
        c.note(`본문 ${JSON.stringify(fp)} / 표 ${tables.length} ${JSON.stringify(pasted)}`);
        const all = fp.join('|') + '|' + pasted.join('|');
        c.ok(all.includes('a') && all.includes('b'), `붙인 내용에 a·b (${all})`);
        c.ok(!fp.some((x) => x === 'e'), `묵은 'e' 가 붙지 않았다 (${JSON.stringify(fp)})`);
        c.eq(texts(await tableCells(ed, 0, t.para, t.ci)), [...'abcdefghi'], '원래 표 그대로');
      });
      c.done();
    },
  },
];
