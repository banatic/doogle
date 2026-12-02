// 머리말/꼬리말 편집 중의 표 명령 — 머리말에서 표 만들기가 본문에 잘못 들어가지 않는가.
import {
  Checks, withEditor, newBlankDoc, editorState, bodyTables, healthy, typeText, press, sleep, runCommand, ribbonEnabled,
  clickRibbonTab,
} from './lib.mjs';

export const tests = [
  {
    name: '머리말 편집 중 표 만들기 — 본문에 표가 생기지 않는다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await typeText(ed, 'body');
        await runCommand(ed, 'page:header-create');
        await sleep(400);
        const inHf = await ed.page.evaluate(() => window.__IH.cursor.isInHeaderFooter());
        c.ok(inHf, '머리말 편집 상태');
        await typeText(ed, 'H');
        await healthy(ed, c, '머리말 타자');
        await clickRibbonTab(ed, '입력');
        const enabled = await ribbonEnabled(ed, 'table:create');
        c.note(`머리말 편집 중 표 단추 켜짐=${enabled}`);
        if (enabled) {
          await ed.page.evaluate(() => {
            const el = [...document.querySelectorAll('[data-cmd="table:create"]')].find((e) => e.getBoundingClientRect().width > 0);
            el?.click();
          });
          await sleep(200);
          const cell = await ed.page.evaluate(() => {
            const el = document.querySelector('div[data-row="1"][data-col="1"]');
            if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
          });
          if (cell) { await ed.page.mouse.move(cell.x, cell.y); await ed.page.mouse.click(cell.x, cell.y); }
          await sleep(400);
        }
        await healthy(ed, c, '머리말 중 표 만들기');
        const tables = await bodyTables(ed);
        c.eq(tables.length, 0, '본문에 표가 생기지 않았다');
        const st = await editorState(ed);
        c.ok(await ed.page.evaluate(() => window.__IH.cursor.isInHeaderFooter()), `여전히 머리말 편집 (pos ${JSON.stringify(st.pos)})`);
        await typeText(ed, 'Z');
        await healthy(ed, c, '그 뒤 타자');
      });
      c.done();
    },
  },
];
