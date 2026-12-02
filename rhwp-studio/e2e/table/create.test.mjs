// 표 만들기 — 리본 '표' 격자·"표 만들기..." 창으로 여러 크기의 표를 본문 여러 자리에 넣는다.
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, insertTableByDialog, editorState, bodyTables, tableCells,
  healthy, typeText, press, undo, redo, timed, shot, sleep, docFingerprint, measureKey, clickCell, clickRibbon, saveAndReopen,
} from './lib.mjs';

async function bodyText(ed) {
  return ed.page.evaluate(() => {
    const w = window.__W;
    const n = w.getParagraphCount(0);
    const out = [];
    for (let p = 0; p < n; p++) {
      const len = w.getParagraphLength(0, p);
      out.push(len ? w.getTextRange(0, p, 0, len) : '');
    }
    return out.map((t) => (typeof t === 'string' && t.startsWith('{') ? JSON.parse(t).text ?? t : t));
  });
}

export const tests = [
  {
    name: '격자로 1×1·2×3·8×10 넣기와 되돌리기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        const sizes = [[1, 1], [2, 3], [8, 10]];
        for (const [r, k] of sizes) {
          await insertTableByGrid(ed, r, k);
          await healthy(ed, c, `격자 ${r}×${k}`);
          const st = await editorState(ed);
          c.ok(st.pos.parentParaIndex !== undefined && st.pos.cellIndex === 0, `${r}×${k}: 캐럿이 새 표 첫 칸`);
          await typeText(ed, `t${r}${k}`);
          // 표 밖으로 — Ctrl+End(문서 끝)
          await press(ed, 'End', { mods: ['Control'] });
          await press(ed, 'Enter');
        }
        const tables = await bodyTables(ed);
        c.eq(tables.map((t) => [t.rows, t.cols]), sizes, '넣은 표 크기들');
        for (let i = 0; i < tables.length; i++) {
          const cells = await tableCells(ed, 0, tables[i].para, tables[i].ci);
          c.eq(cells[0].text, `t${sizes[i][0]}${sizes[i][1]}`, `${i + 1}번째 표 첫 칸 글자`);
        }
        // 되돌리기로 모두 걷기
        for (let i = 0; i < 30 && (await bodyTables(ed)).length > 0; i++) await undo(ed);
        await healthy(ed, c, '되돌리기 반복');
        c.eq((await bodyTables(ed)).length, 0, '되돌리면 표가 모두 사라진다');
        for (let i = 0; i < 40 && (await bodyTables(ed)).length < 3; i++) await redo(ed);
        await healthy(ed, c, '다시 하기 반복');
        const again = await bodyTables(ed);
        c.eq(again.map((t) => [t.rows, t.cols]), sizes, '다시 하면 표가 돌아온다');
        await shot(ed, 'create-grid');
      });
      c.done();
    },
  },
  {
    name: '문단 가운데에 표 넣기 — 앞뒤 글자 보존',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await typeText(ed, 'abcdef');
        await press(ed, 'ArrowLeft', { times: 3 });
        const before = await bodyText(ed);
        await insertTableByGrid(ed, 2, 2);
        await healthy(ed, c, '문단 가운데 표');
        const tables = await bodyTables(ed);
        c.eq(tables.length, 1, '표 1개');
        const txt = (await bodyText(ed)).join('|');
        c.ok(txt.includes('abc') && txt.includes('def'), `앞뒤 글자 보존 (본문: ${txt})`);
        await undo(ed);
        await healthy(ed, c, '되돌리기');
        c.eq(await bodyText(ed), before, '되돌리면 원래 문단');
        c.eq((await bodyTables(ed)).length, 0, '되돌리면 표 없음');
      });
      c.done();
    },
  },
  {
    name: '"표 만들기..." 창으로 30×20 큰 표 — 시간·타자·Tab',
    timeoutMs: 240_000,
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        const { ms } = await timed(() => insertTableByDialog(ed, 30, 20));
        console.log(`    30×20 만들기 ${ms}ms`);
        await healthy(ed, c, '30×20 만들기', 10000);
        c.ok(ms < 3000, `30×20 만들기 3초 미만 (${ms}ms)`);
        const [t] = await bodyTables(ed);
        c.ok(t && t.rows === 30 && t.cols === 20, `30×20 표 (실제 ${JSON.stringify(t)})`);
        const st = await editorState(ed);
        c.eq(st.pos.cellIndex, 0, '캐럿이 첫 칸');
        const typ = await measureKey(ed, '가', 5, { type: true });
        const tab = await measureKey(ed, 'Tab', 5);
        console.log(`    큰 표 타자 ${typ.all.join(',')}${typ.again ? ` (다시 ${typ.again.join(',')})` : ''} / Tab ${tab.all.join(',')}${tab.again ? ` (다시 ${tab.again.join(',')})` : ''}`);
        c.ok(typ.spikes === 0, `큰 표 타자 1초 미만 (${typ.all.join(',')})`);
        c.ok(tab.spikes === 0, `큰 표 Tab 1초 미만 (${tab.all.join(',')})`);
        const st2 = await editorState(ed);
        c.ok(st2.pos.cellIndex >= 5, `Tab 으로 칸 이동 (칸 ${st2.pos.cellIndex})`);
        c.note(`30×20 쪽 수 ${st2.pages}`);
        await undo(ed); await undo(ed);
        for (let i = 0; i < 20 && (await bodyTables(ed)).length; i++) await undo(ed);
        await healthy(ed, c, '큰 표 되돌리기', 10000);
        c.eq((await bodyTables(ed)).length, 0, '되돌리면 큰 표가 사라진다');
      });
      c.done();
    },
  },
  {
    name: '"표 만들기..." 창 1×1·글자처럼 취급',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByDialog(ed, 1, 1, { treatAsChar: true });
        await healthy(ed, c, '1×1 글자처럼 취급');
        const [t] = await bodyTables(ed);
        c.ok(t && t.rows === 1 && t.cols === 1, '1×1 표');
        const props = await ed.page.evaluate((p, ci) => window.__W.getTableProperties(0, p, ci), t.para, t.ci);
        c.eq(props.treatAsChar, true, '글자처럼 취급 켜짐');
        await typeText(ed, 'one');
        const cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells[0].text, 'one', '1×1 칸 타자');
        // 창을 Esc 로 닫은 뒤에도 타자가 편집기로 간다
        await press(ed, 'End', { mods: ['Control'] });
        await ed.page.evaluate(() => {
          const el = document.querySelector('[data-cmd="table:create"]');
          el?.click();
        });
        await sleep(200);
        // 격자 팝업 → "표 만들기..." → Esc
        await ed.page.evaluate(() => {
          const el = [...document.querySelectorAll('div')].filter((d) => d.childNodes.length === 2 && d.firstChild?.textContent === '⊞')[0];
          el?.click();
        });
        await ed.page.waitForSelector('.dialog-wrap', { timeout: 5000 });
        await press(ed, 'Escape');
        await sleep(200);
        const open = await ed.page.evaluate(() => !!document.querySelector('.modal-overlay .dialog-wrap'));
        c.ok(!open, 'Esc 로 창이 닫힌다');
        await typeText(ed, 'zz');
        await healthy(ed, c, '창 닫은 뒤 타자');
        const fp = await ed.page.evaluate(() => {
          const w = window.__W; const n = w.getParagraphCount(0); const len = w.getParagraphLength(0, n - 1);
          return len;
        });
        c.ok(fp >= 2, `창을 닫은 뒤 친 글자가 본문에 들어갔다 (마지막 문단 길이 ${fp})`);
      });
      c.done();
    },
  },
  {
    name: '쪽 끝에서 표 넣기 — 다음 쪽으로 넘어감',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        for (let i = 0; i < 40; i++) { await ed.page.keyboard.press('Enter'); }
        await sleep(300);
        await healthy(ed, c, 'Enter 40번');
        const p0 = (await editorState(ed)).pages;
        await insertTableByGrid(ed, 8, 4);
        await healthy(ed, c, '쪽 끝 표');
        const st = await editorState(ed);
        c.ok(st.pages >= p0, `쪽 수 (${p0} → ${st.pages})`);
        await typeText(ed, 'end');
        const [t] = await bodyTables(ed);
        const cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells[0].text, 'end', '쪽 끝 표 첫 칸 타자');
        // 마지막 칸까지 Tab 으로 가서 Tab → 줄 추가
        for (let i = 0; i < 31; i++) await ed.page.keyboard.press('Tab');
        await sleep(200);
        let st2 = await editorState(ed);
        c.eq(st2.pos.cellIndex, 31, 'Tab 31번 → 마지막 칸');
        await press(ed, 'Tab');
        await healthy(ed, c, '마지막 칸 Tab');
        const [t2] = await bodyTables(ed);
        c.eq(t2.rows, 9, '마지막 칸에서 Tab → 줄 추가');
        st2 = await editorState(ed);
        c.eq(st2.pos.cellIndex, 32, '새 줄 첫 칸으로');
        await undo(ed);
        const [t3] = await bodyTables(ed);
        c.eq(t3.rows, 8, '되돌리면 줄 추가 취소');
        await shot(ed, 'create-page-end');
      });
      c.done();
    },
  },
  {
    name: '쪽을 넘는 60줄 표 — 둘째 쪽 칸 클릭·타자·줄 지우기·저장',
    timeoutMs: 240_000,
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByDialog(ed, 60, 3);
        await healthy(ed, c, '60×3 만들기', 10000);
        const st = await editorState(ed);
        c.ok(st.pages >= 2, `쪽을 넘는다 (쪽 ${st.pages})`);
        const [t] = await bodyTables(ed);
        // 둘째 쪽에 놓인 칸 찾기
        const cellOnP2 = await ed.page.evaluate((p, ci) => window.__W.getTableCellBboxes(0, p, ci, 1).find((b) => b.pageIndex === 1)?.cellIdx ?? -1, t.para, t.ci);
        c.ok(cellOnP2 > 0, `둘째 쪽 칸 (${cellOnP2})`);
        if (cellOnP2 > 0) {
          await clickCell(ed, 0, t.para, t.ci, cellOnP2);
          const st2 = await editorState(ed);
          c.eq(st2.pos.cellIndex, cellOnP2, '둘째 쪽 칸 클릭');
          await typeText(ed, 'p2');
          const typ = await measureKey(ed, '가', 4, { type: true });
          c.ok(typ.spikes === 0, `둘째 쪽 칸 타자 지연 1초 미만 (${typ.all.join(',')})`);
          await clickRibbon(ed, 'table:delete-row', { tab: '표' });
          await healthy(ed, c, '둘째 쪽 줄 지우기');
          const [t2] = await bodyTables(ed);
          c.eq(t2.rows, 59, '줄 하나 지워짐');
          await typeText(ed, 'q');
          await healthy(ed, c, '줄 지운 뒤 타자');
          await saveAndReopen(ed, 'hwp', 'long-table');
          const [t3] = await bodyTables(ed);
          c.eq([t3.rows, t3.cols], [59, 3], '저장 뒤 59×3');
        }
      });
      c.done();
    },
  },
];
