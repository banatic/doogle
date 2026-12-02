// 표·셀 속성 창 — 셀 탭(세로 정렬·안 여백), 기본 탭(글자처럼 취급), 표 탭(배경), 바꾼 직후 다시 편집·선택·크기 조절,
// 되돌리기, 안쪽 표 속성(바깥 표를 건드리지 않음).
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables, tableCells,
  clickRibbon, clickCell, cellClientRect, contextMenuCommand, healthy, typeText, press, undo,
  sleep, shot, tableDimsByPath, saveAndReopen,
} from './lib.mjs';

/** 열린 표·셀 속성 창에서 탭을 고른다. */
async function pickTab(ed, label) {
  await ed.page.evaluate((label) => {
    const b = [...document.querySelectorAll('.tcp-dialog .dialog-tab')].find((x) => x.textContent?.trim() === label);
    b?.click();
  }, label);
  await sleep(80);
}

/** 보이는 패널 안에서 글자가 같은 단추를 누른다. */
async function clickInPanel(ed, text) {
  const ok = await ed.page.evaluate((text) => {
    const panel = document.querySelector('.tcp-dialog .dialog-tab-panel.active');
    const b = [...(panel?.querySelectorAll('button') ?? [])].find((x) => x.textContent?.trim() === text);
    if (!b) return false; b.click(); return true;
  }, text);
  if (!ok) throw new Error(`패널 단추 없음: ${text}`);
}

/** 보이는 패널 안에서 글자 붙은 체크 상자를 원하는 값으로. */
async function setCheck(ed, labelText, value) {
  const ok = await ed.page.evaluate((labelText, value) => {
    const panel = document.querySelector('.tcp-dialog .dialog-tab-panel.active');
    const lab = [...(panel?.querySelectorAll('label') ?? [])].find((x) => x.textContent?.trim().startsWith(labelText));
    const inp = lab?.querySelector('input[type="checkbox"]') ?? (lab?.htmlFor ? document.getElementById(lab.htmlFor) : null);
    if (!inp) return false;
    if (inp.checked !== value) inp.click();
    return true;
  }, labelText, value);
  if (!ok) throw new Error(`체크 상자 없음: ${labelText}`);
}

async function confirmDialog(ed) {
  await ed.page.evaluate(() => {
    const b = [...document.querySelectorAll('.tcp-dialog .dialog-footer button')].find((x) => x.textContent?.trim() === '확인');
    b?.click();
  });
  await sleep(300);
}

async function cellProps(ed, t, cellIdx) {
  return ed.page.evaluate((p, ci, c) => window.__W.getCellProperties(0, p, ci, c), t.para, t.ci, cellIdx);
}
async function tableProps(ed, t) {
  return ed.page.evaluate((p, ci) => window.__W.getTableProperties(0, p, ci), t.para, t.ci);
}

export const tests = [
  {
    name: '셀 속성(세로 정렬·안 여백·글자처럼 취급) 적용 뒤 편집·F5 크기 조절·되돌리기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByGrid(ed, 2, 3);
        const [t] = await bodyTables(ed);
        await typeText(ed, 'p');
        const before = await cellProps(ed, t, 0);
        const tBefore = await tableProps(ed, t);
        await clickRibbon(ed, 'table:cell-props', { tab: '표' });
        await ed.page.waitForSelector('.tcp-dialog', { timeout: 5000 });
        await pickTab(ed, '셀');
        await clickInPanel(ed, '아래쪽');
        await setCheck(ed, '안 여백 지정', true);
        await ed.page.evaluate(() => {
          const panel = document.querySelector('.tcp-dialog .dialog-tab-panel.active');
          const inputs = [...panel.querySelectorAll('.tcp-margin-row input[type="number"]')];
          for (const i of inputs) { i.value = '3.0'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); }
        });
        await pickTab(ed, '기본');
        await setCheck(ed, '글자처럼 취급', !tBefore.treatAsChar);
        await confirmDialog(ed);
        await healthy(ed, c, '셀 속성 확인');
        const open = await ed.page.evaluate(() => !!document.querySelector('.tcp-dialog'));
        c.ok(!open, '창이 닫혔다');
        const after = await cellProps(ed, t, 0);
        const tAfter = await tableProps(ed, t);
        c.eq(after.verticalAlign, 2, '세로 정렬 아래쪽');
        c.eq(after.applyInnerMargin, true, '안 여백 지정 켜짐');
        c.ok(after.paddingLeft > 0 && after.paddingLeft !== before.paddingLeft, `안 여백 바뀜 (${before.paddingLeft} → ${after.paddingLeft})`);
        c.eq(tAfter.treatAsChar, !tBefore.treatAsChar, '글자처럼 취급 바뀜');
        // 바로 이어서 타자 — 초점이 편집기로 돌아와야 한다
        await typeText(ed, 'q');
        let cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells[0].text, 'pq', '창 닫은 뒤 타자가 같은 칸에');
        await press(ed, 'Tab'); await typeText(ed, 'r');
        cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells[1].text, 'r', 'Tab 뒤 타자');
        // F5 + Ctrl+→ 로 칸 너비 늘리기
        const w0 = (await cellProps(ed, t, 1)).width;
        await press(ed, 'F5');
        await press(ed, 'ArrowRight', { mods: ['Control'] });
        await press(ed, 'ArrowRight', { mods: ['Control'] });
        await press(ed, 'Escape');
        await healthy(ed, c, 'F5 Ctrl+→');
        const w1 = (await cellProps(ed, t, 1)).width;
        c.ok(w1 > w0, `Ctrl+→ 로 칸 너비가 늘었다 (${w0} → ${w1})`);
        // 되돌리기: 크기 2번, 타자 2번(r, q?)… 속성까지 되돌린다
        for (let i = 0; i < 10 && (await cellProps(ed, t, 0)).verticalAlign === 2; i++) await undo(ed);
        await healthy(ed, c, '되돌리기');
        const back = await cellProps(ed, t, 0);
        c.eq(back.verticalAlign, before.verticalAlign, '되돌리면 세로 정렬 원래대로');
        c.eq((await tableProps(ed, t)).treatAsChar, tBefore.treatAsChar, '되돌리면 글자처럼 취급 원래대로');
        cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells[0].text, 'p', '되돌린 뒤 첫 칸 글자');
        await shot(ed, 'props-cell');
      });
      c.done();
    },
  },
  {
    name: '표 속성(배경 색) — Esc 표 선택 → 차림표 표 속성 → 저장 뒤 유지',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByGrid(ed, 2, 2);
        const [t] = await bodyTables(ed);
        await typeText(ed, 'bg');
        await press(ed, 'Escape');
        let st = await editorState(ed);
        c.ok(st.tableObj, 'Esc → 표 개체 선택');
        const r = await cellClientRect(ed, 0, t.para, t.ci, 3);
        // 표 개체 선택에서 오른쪽 단추(표 안을 누르면 칸 차림표가 될 수 있다 — 둘 다 표·셀 속성 명령)
        await contextMenuCommand(ed, r.cx, r.cy, 'table:cell-props');
        await ed.page.waitForSelector('.tcp-dialog', { timeout: 5000 });
        const tabs = await ed.page.evaluate(() => [...document.querySelectorAll('.tcp-dialog .dialog-tab')].map((x) => x.textContent?.trim()));
        c.note(`탭: ${tabs.join(',')}`);
        if (tabs.includes('배경')) {
          await pickTab(ed, '배경');
          await ed.page.evaluate(() => {
            const panel = document.querySelector('.tcp-dialog .dialog-tab-panel.active');
            const radios = [...panel.querySelectorAll('input[type="radio"][name="bgFill"]')];
            radios[1]?.click();
            const color = panel.querySelector('input[type="color"]');
            color.value = '#ffcc00'; color.dispatchEvent(new Event('input', { bubbles: true })); color.dispatchEvent(new Event('change', { bubbles: true }));
          });
        }
        await confirmDialog(ed);
        await healthy(ed, c, '표 속성 확인');
        const tp = await tableProps(ed, t);
        const cp = await cellProps(ed, t, 0);
        const fill = tp.fillType === 'solid' ? tp.fillColor : cp.fillColor;
        c.ok(tabs.includes('배경'), '표 속성 창에 배경 탭');
        c.ok(String(fill).toLowerCase().includes('ffcc00'), `배경 색 적용 (표 ${tp.fillType}/${tp.fillColor}, 칸 ${cp.fillType}/${cp.fillColor})`);
        // 다시 칸을 눌러 편집
        await clickCell(ed, 0, t.para, t.ci, 3);
        await typeText(ed, 'z');
        const cells = await tableCells(ed, 0, t.para, t.ci);
        c.eq(cells[3].text, 'z', '속성 뒤 칸 클릭·타자');
        for (const fmt of ['hwpx', 'hwp']) {
          await saveAndReopen(ed, fmt, `props-bg-${fmt}`);
          await healthy(ed, c, `${fmt} 다시 열기`);
          const [t2] = await bodyTables(ed);
          const tp2 = await tableProps(ed, t2);
          const cp2 = await cellProps(ed, t2, 0);
          const fill2 = tp2.fillType === 'solid' ? tp2.fillColor : cp2.fillColor;
          c.ok(String(fill2).toLowerCase().includes('ffcc00'), `${fmt}: 배경 색 유지 (${tp2.fillColor}/${cp2.fillColor})`);
          const cells2 = await tableCells(ed, 0, t2.para, t2.ci);
          c.eq(cells2.map((x) => x.text), ['bg', '', '', 'z'], `${fmt}: 칸 글자 유지`);
        }
      });
      c.done();
    },
  },
  {
    name: '안쪽 표 셀 속성은 안쪽 표에만 걸린다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByGrid(ed, 2, 2);
        const [outer] = await bodyTables(ed);
        await insertTableByGrid(ed, 2, 2);
        const st = await editorState(ed);
        c.eq(st.pos.cellPath?.length, 2, '안쪽 표 안');
        const path = st.pos.cellPath;
        const outerBefore = await cellProps(ed, outer, 0);
        const innerBefore = await ed.page.evaluate((ppi, p) => window.__W.getCellPropertiesByPath(0, ppi, JSON.stringify(p), 0), outer.para, path);
        await clickRibbon(ed, 'table:cell-props', { tab: '표' });
        await ed.page.waitForSelector('.tcp-dialog', { timeout: 5000 });
        await pickTab(ed, '셀');
        await clickInPanel(ed, innerBefore.verticalAlign === 2 ? '위쪽' : '아래쪽');
        await confirmDialog(ed);
        await healthy(ed, c, '안쪽 표 셀 속성');
        const outerAfter = await cellProps(ed, outer, 0);
        const innerAfter = await ed.page.evaluate((ppi, p) => window.__W.getCellPropertiesByPath(0, ppi, JSON.stringify(p), 0), outer.para, path);
        c.eq(outerAfter.verticalAlign, outerBefore.verticalAlign, '바깥 칸 세로 정렬 그대로');
        c.ok(innerAfter.verticalAlign !== innerBefore.verticalAlign, `안쪽 칸 세로 정렬 바뀜 (${innerBefore.verticalAlign} → ${innerAfter.verticalAlign})`);
        const d = await tableDimsByPath(ed, 0, outer.para, path);
        c.eq([d.rowCount, d.colCount], [2, 2], '안쪽 표 구조 그대로');
      });
      c.done();
    },
  },
  {
    name: '셀 테두리/배경(각 셀마다) — 안쪽 표에서 바깥 표를 건드리지 않는다',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByGrid(ed, 2, 2);
        const [outer] = await bodyTables(ed);
        // 바깥 표 먼저: 각 셀마다 배경 색
        const r0 = await cellClientRect(ed, 0, outer.para, outer.ci, 1);
        await ed.page.mouse.click(r0.cx, r0.cy);
        await contextMenuCommand(ed, r0.cx, r0.cy, 'table:border-each');
        await ed.page.waitForSelector('.dialog-wrap', { timeout: 5000 });
        await ed.page.evaluate(() => {
          const tabs = [...document.querySelectorAll('.dialog-wrap .dialog-tab')];
          tabs.find((x) => x.textContent?.trim() === '배경')?.click();
        });
        await sleep(100);
        await ed.page.evaluate(() => {
          const panel = document.querySelector('.dialog-wrap .dialog-tab-panel.active') ?? document.querySelector('.dialog-wrap');
          const radios = [...panel.querySelectorAll('input[type="radio"]')].filter((r) => r.name.toLowerCase().includes('bg') || r.name.toLowerCase().includes('fill'));
          radios[1]?.click();
          const color = panel.querySelector('input[type="color"]');
          if (color) { color.value = '#00aa00'; color.dispatchEvent(new Event('input', { bubbles: true })); color.dispatchEvent(new Event('change', { bubbles: true })); }
          const ok = [...document.querySelectorAll('.dialog-wrap .dialog-footer button')].find((x) => x.textContent?.trim() === '확인' || x.textContent?.trim() === '설정');
          ok?.click();
        });
        await sleep(300);
        await healthy(ed, c, '바깥 칸 배경');
        const o1 = await cellProps(ed, outer, 1);
        c.ok(String(o1.fillColor).toLowerCase().includes('00aa00'), `바깥 칸 배경 적용 (${o1.fillType}/${o1.fillColor})`);
        // 안쪽 표에서 각 셀마다 배경 → 바깥 표 칸 배경은 그대로여야 한다
        await clickCell(ed, 0, outer.para, outer.ci, 0);
        await insertTableByGrid(ed, 2, 2);
        const st = await editorState(ed);
        const path = st.pos.cellPath;
        const outerFills = [];
        for (let i = 0; i < 4; i++) outerFills.push((await cellProps(ed, outer, i)).fillColor);
        const rr = await (async () => {
          const b = await ed.page.evaluate((ppi, p) => window.__W.getTableCellBboxesByPath(0, ppi, JSON.stringify(p)).find((x) => x.cellIdx === 0), outer.para, path);
          const tl = await ed.page.evaluate((pi, x, y) => { const r = window.rhwpStudio.view.pageToContent(pi, x, y); const cr = document.querySelector('#scroll-container > #scroll-content').getBoundingClientRect(); return { x: cr.left + r.left, y: cr.top + r.top, z: r.zoom }; }, b.pageIndex, b.x, b.y);
          return { cx: tl.x + (b.w * tl.z) / 2, cy: tl.y + (b.h * tl.z) / 2 };
        })();
        await contextMenuCommand(ed, rr.cx, rr.cy, 'table:border-each');
        await ed.page.waitForSelector('.dialog-wrap', { timeout: 5000 });
        await ed.page.evaluate(() => {
          const tabs = [...document.querySelectorAll('.dialog-wrap .dialog-tab')];
          tabs.find((x) => x.textContent?.trim() === '배경')?.click();
        });
        await sleep(100);
        await ed.page.evaluate(() => {
          const panel = document.querySelector('.dialog-wrap .dialog-tab-panel.active') ?? document.querySelector('.dialog-wrap');
          const radios = [...panel.querySelectorAll('input[type="radio"]')].filter((r) => r.name.toLowerCase().includes('bg') || r.name.toLowerCase().includes('fill'));
          radios[1]?.click();
          const color = panel.querySelector('input[type="color"]');
          if (color) { color.value = '#ff0000'; color.dispatchEvent(new Event('input', { bubbles: true })); color.dispatchEvent(new Event('change', { bubbles: true })); }
          const ok = [...document.querySelectorAll('.dialog-wrap .dialog-footer button')].find((x) => x.textContent?.trim() === '확인' || x.textContent?.trim() === '설정');
          ok?.click();
        });
        await sleep(300);
        await healthy(ed, c, '안쪽 칸 배경');
        const outerFills2 = [];
        for (let i = 0; i < 4; i++) outerFills2.push((await cellProps(ed, outer, i)).fillColor);
        c.eq(outerFills2, outerFills, '바깥 표 칸 배경 그대로');
        const inner0 = await ed.page.evaluate((ppi, p) => window.__W.getCellPropertiesByPath(0, ppi, JSON.stringify(p), 0), outer.para, path);
        c.ok(String(inner0.fillColor).toLowerCase().includes('ff0000'), `안쪽 칸 배경 적용 (${inner0.fillType}/${inner0.fillColor})`);
      });
      c.done();
    },
  },
  {
    name: '캡션 넣기(차림표) → 캡션 타자 → 칸으로 돌아와 편집 → 저장 뒤 유지',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await newBlankDoc(ed);
        await insertTableByGrid(ed, 2, 2);
        const [t] = await bodyTables(ed);
        const r = await cellClientRect(ed, 0, t.para, t.ci, 0);
        await contextMenuCommand(ed, r.cx, r.cy, 'table:caption-toggle');
        await healthy(ed, c, '캡션 넣기');
        c.eq((await tableProps(ed, t)).hasCaption, true, '캡션이 생겼다');
        await typeText(ed, 'CAP');
        await healthy(ed, c, '캡션 타자');
        await clickCell(ed, 0, t.para, t.ci, 3);
        await typeText(ed, 'd');
        await healthy(ed, c, '칸으로 돌아와 타자');
        c.eq((await tableCells(ed, 0, t.para, t.ci))[3].text, 'd', '칸 타자');
        await saveAndReopen(ed, 'hwp', 'caption');
        const [t2] = await bodyTables(ed);
        c.eq((await tableProps(ed, t2)).hasCaption, true, '저장 뒤 캡션 유지');
        const capLen = await ed.page.evaluate((p, ci) => window.__W.getCellParagraphLength(0, p, ci, 65534, 0), t2.para, t2.ci);
        c.ok(capLen >= 3, `캡션 글자 유지 (길이 ${capLen})`);
      });
      c.done();
    },
  },
];
