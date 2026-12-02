// 크기 — 칸 경계선을 마우스로 끌어 칸 너비·줄 높이 바꾸기, F5 + Ctrl/Alt+화살표, 표 전체(F5 세 번 + Ctrl+화살표).
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables, tableCells,
  cellClientRect, clickCell, healthy, typeText, press, sleep, undoDepth, undoTo,
} from './lib.mjs';

async function widths(ed, t) {
  return ed.page.evaluate((p, ci) => {
    const w = window.__W; const d = w.getTableDimensions(0, p, ci);
    return Array.from({ length: d.cellCount }, (_, i) => w.getCellProperties(0, p, ci, i)).map((x) => ({ w: x.width, h: x.height }));
  }, t.para, t.ci);
}

async function drag(ed, x0, y0, x1, y1) {
  const m = ed.page.mouse;
  await m.move(x0, y0);
  await sleep(80);
  await m.down();
  for (let i = 1; i <= 8; i++) await m.move(x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8);
  await m.up();
  await sleep(300);
}

export const tests = [
  {
    name: '세로 경계선 끌어 칸 너비 바꾸기·되돌리기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByGrid(ed, 2, 3);
        const [t] = await bodyTables(ed);
        const depth0 = await undoDepth(ed);
        const w0 = await widths(ed, t);
        const r0 = await cellClientRect(ed, 0, t.para, t.ci, 0);
        const bx = r0.x + r0.w; // 첫 칸 오른쪽 경계
        await drag(ed, bx, r0.cy, bx + 40, r0.cy);
        await healthy(ed, c, '세로 경계 끌기');
        const w1 = await widths(ed, t);
        c.ok(w1[0].w > w0[0].w, `첫 칸 너비가 늘었다 (${w0[0].w} → ${w1[0].w})`);
        c.ok(w1[1].w < w0[1].w, `둘째 칸 너비가 줄었다 (${w0[1].w} → ${w1[1].w})`);
        c.eq(w1[3].w, w1[0].w, '아래 줄 첫 칸도 같은 너비(세로 경계 전체)');
        // 끈 뒤 칸 클릭·타자
        await clickCell(ed, 0, t.para, t.ci, 1);
        await typeText(ed, 'w');
        const cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells[1].text, 'w', '끈 뒤 칸 타자');
        await undoTo(ed, depth0);
        const w2 = await widths(ed, t);
        c.eq(w2.map((x) => x.w), w0.map((x) => x.w), '되돌리면 너비 원래대로');
      });
      c.done();
    },
  },
  {
    name: '가로 경계선 끌어 줄 높이 바꾸기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByGrid(ed, 3, 2);
        const [t] = await bodyTables(ed);
        const h0 = await widths(ed, t);
        const r0 = await cellClientRect(ed, 0, t.para, t.ci, 0);
        const by = r0.y + r0.h;
        await drag(ed, r0.cx, by, r0.cx, by + 30);
        await healthy(ed, c, '가로 경계 끌기');
        const h1 = await widths(ed, t);
        c.ok(h1[0].h > h0[0].h, `첫 줄 높이가 늘었다 (${h0[0].h} → ${h1[0].h})`);
        await clickCell(ed, 0, t.para, t.ci, 0);
        await typeText(ed, 'h');
        c.eq((await tableCells(ed, 0, t.para, t.ci))[0].text, 'h', '끈 뒤 타자');
      });
      c.done();
    },
  },
  {
    name: 'F5 + Alt/Ctrl+화살표 칸 크기, F5 세 번 + Ctrl+화살표 표 전체',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByGrid(ed, 2, 2);
        const [t] = await bodyTables(ed);
        const depth0 = await undoDepth(ed);
        const w0 = await widths(ed, t);
        await press(ed, 'F5');
        await press(ed, 'ArrowRight', { mods: ['Control'] });
        await healthy(ed, c, 'Ctrl+→');
        const w1 = await widths(ed, t);
        c.ok(w1[0].w > w0[0].w, `Ctrl+→ 첫 칸 넓어짐 (${w0[0].w} → ${w1[0].w})`);
        await press(ed, 'ArrowDown', { mods: ['Control'] });
        const w2 = await widths(ed, t);
        c.ok(w2[0].h > w1[0].h, `Ctrl+↓ 첫 줄 높아짐 (${w1[0].h} → ${w2[0].h})`);
        await press(ed, 'ArrowLeft', { mods: ['Alt'] });
        await healthy(ed, c, 'Alt+←');
        const w3 = await widths(ed, t);
        c.note(`Alt+← ${w2[0].w} → ${w3[0].w}`);
        // F5 세 번 → 표 전체 → Ctrl+→
        await press(ed, 'F5'); await press(ed, 'F5');
        const st = await editorState(ed);
        c.ok(st.cellSel && st.range && st.range.endRow === 1 && st.range.endCol === 1, `F5 세 번 → 전체 칸 (${JSON.stringify(st.range)})`);
        const sum0 = (await widths(ed, t)).slice(0, 2).reduce((a, x) => a + x.w, 0);
        await press(ed, 'ArrowRight', { mods: ['Control'] });
        await healthy(ed, c, '표 전체 Ctrl+→');
        const sum1 = (await widths(ed, t)).slice(0, 2).reduce((a, x) => a + x.w, 0);
        c.ok(sum1 > sum0, `표 전체 너비가 늘었다 (${sum0} → ${sum1})`);
        await press(ed, 'Escape');
        await typeText(ed, 'k');
        await healthy(ed, c, '크기 조절 뒤 타자');
        const cells = await tableCells(ed, 0, t.para, t.ci);
        c.ok(cells.some((x) => x.text === 'k'), '크기 조절 뒤 타자가 칸에');
        await undoTo(ed, depth0);
        c.eq((await widths(ed, t)).map((x) => x.w), w0.map((x) => x.w), '되돌리면 너비 원래대로');
      });
      c.done();
    },
  },
  {
    name: '안쪽 표 경계선 끌기는 안쪽 표에만',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByGrid(ed, 2, 2);
        const [outer] = await bodyTables(ed);
        await insertTableByGrid(ed, 2, 2);
        const st = await editorState(ed);
        const path = st.pos.cellPath;
        const outerW0 = await widths(ed, outer);
        const b = await ed.page.evaluate((ppi, p) => window.__W.getTableCellBboxesByPath(0, ppi, JSON.stringify(p)).find((x) => x.cellIdx === 0), outer.para, path);
        const tl = await ed.page.evaluate((pi, x, y) => { const r = window.rhwpStudio.view.pageToContent(pi, x, y); const cr = document.querySelector('#scroll-container > #scroll-content').getBoundingClientRect(); return { x: cr.left + r.left, y: cr.top + r.top, z: r.zoom }; }, b.pageIndex, b.x, b.y);
        const bx = tl.x + b.w * tl.z; const cy = tl.y + (b.h * tl.z) / 2;
        const innerW0 = await ed.page.evaluate((ppi, p) => window.__W.getCellPropertiesByPath(0, ppi, JSON.stringify(p), 0).width, outer.para, path);
        await drag(ed, bx, cy, bx + 20, cy);
        await healthy(ed, c, '안쪽 경계 끌기');
        const innerW1 = await ed.page.evaluate((ppi, p) => window.__W.getCellPropertiesByPath(0, ppi, JSON.stringify(p), 0).width, outer.para, path);
        const outerW1 = await widths(ed, outer);
        c.ok(innerW1 !== innerW0, `안쪽 칸 너비 바뀜 (${innerW0} → ${innerW1})`);
        c.eq(outerW1.map((x) => x.w), outerW0.map((x) => x.w), '바깥 표 너비 그대로');
      });
      c.done();
    },
  },
];
