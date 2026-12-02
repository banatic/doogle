// 편집 문맥 — 머리말/꼬리말·각주·표 칸 안에서 실행한 넣기 명령이 제자리에 들어가는가(결함 유형 3).
//
// 기준(한컴): 머리말·꼬리말·각주 편집 중에는 본문이 바뀌면 안 된다. 그 문맥에서 못 넣는 개체(각주 안의 각주,
// 머리말 안의 각주·미주 등)는 명령이 꺼지거나 아무 일도 없어야 하고, 넣을 수 있는 것은 그 문맥 안에 들어가야 한다.
import {
  T, Checks, inPage, newBlank, sleep, typeText, clickRibbon, openRibbonTab, act, editorHasFocus, insertTableGrid,
  listControls, pageToClient, press, closeAllOverlays,
} from './lib.mjs';

/** 본문 지문 — 구역별 문단 글·길이 + 본문 개체(머리말·꼬리말·각주 밖) 목록 */
async function bodyPrint(ed) {
  return inPage(ed, (ih, wasm) => {
    const paras = [];
    const secs = wasm.getSectionCount();
    for (let s = 0; s < secs; s++) {
      const n = wasm.getParagraphCount(s);
      for (let p = 0; p < n; p++) {
        const len = wasm.getParagraphLength(s, p);
        // 문단 길이에는 개체 표식이 안 잡힌다 — 각주·미주는 따로 센다
        let notes = 0;
        for (let ci = 0; ci < 12; ci++) { try { if (wasm.getFootnoteInfo(s, p, ci)?.ok) notes++; } catch { /* 각주 아님 */ } }
        paras.push(`${s}/${p}:${len}:${len ? wasm.getTextRange(s, p, 0, len) : ''}${notes ? `+각주${notes}` : ''}`);
      }
    }
    const ctrls = [];
    for (let pg = 0; pg < wasm.pageCount; pg++) {
      for (const c of wasm.getPageControlLayout(pg).controls) {
        if (c.headerFooter) continue;
        ctrls.push(`${c.type}@${c.secIdx}/${c.paraIdx}/${c.controlIdx}${c.cellPath ? 'cell' : ''}`);
      }
    }
    return { paras, ctrls };
  });
}

async function hfControls(ed) {
  return (await listControls(ed)).filter((c) => c.headerFooter);
}

async function modes(ed) {
  return inPage(ed, (ih) => ({ hf: ih.cursor.isInHeaderFooter(), fn: ih.cursor.isInFootnote() }));
}

async function cmdEnabled(ed, id) {
  return ed.page.evaluate((id) => window.rhwpStudio.automation.isEnabled(id), id);
}

/** 문맥에 들어가는 길: 'header' | 'footnote' */
async function enter(ed, where) {
  if (where === 'header') {
    await clickRibbon(ed, 'page:header-create', 'page');
    await sleep(300);
    await typeText(ed, 'HEAD');
  } else {
    await clickRibbon(ed, 'insert:footnote', 'insert');
    await sleep(300);
    await typeText(ed, 'NOTE');
  }
  const m = await modes(ed);
  if (where === 'header' && !m.hf) throw new Error('머리말 편집에 들어가지 못함');
  if (where === 'footnote' && !m.fn) throw new Error('각주 편집에 들어가지 못함');
}

/** 그 문맥에서 각 넣기 명령을 실행한다. 창이 뜨면 기본값으로 확인을 누른다. */
const INSERTS = [
  { id: 'insert:footnote', tab: 'insert', label: '각주' },
  { id: 'insert:endnote', tab: 'insert', label: '미주' },
  { id: 'insert:equation', tab: 'insert', label: '수식', dialog: true },
  { id: 'insert:symbols', tab: 'insert', label: '문자표', dialog: true },
  { id: 'insert:bookmark', tab: 'insert', label: '책갈피', dialog: true },
  { id: 'insert:hyperlink', tab: 'insert', label: '하이퍼링크', dialog: true },
  { id: 'insert:field', tab: 'insert', label: '누름틀', dialog: true },
  { id: 'page:break', tab: 'page', label: '쪽 나누기' },
  { id: 'page:column-break', tab: 'page', label: '단 나누기' },
  { id: 'page:col-2', tab: 'page', label: '다단 둘' },
];

async function confirmDialog(ed) {
  // 떠 있는 창의 기본(확인·넣기) 단추를 누른다. 없으면 Esc.
  const b = await ed.page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const prim = [...document.querySelectorAll('.dialog-btn-primary, .dialog-footer button')].filter(vis)[0];
    if (!prim) return null;
    const r = prim.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, t: prim.textContent.trim() };
  });
  if (b) { await ed.page.mouse.click(b.x, b.y); await sleep(300); }
  await closeAllOverlays(ed);
  return b?.t ?? null;
}

function contextTest(where) {
  return INSERTS.map((ins) => T(`문맥: ${where === 'header' ? '머리말' : '각주'} 편집 중 ${ins.label} — 본문이 바뀌지 않는다`, async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'body text here');
    const c = new Checks();
    await enter(ed, where);
    const before = await bodyPrint(ed);
    const hfBefore = await hfControls(ed);
    const enabled = await cmdEnabled(ed, ins.id);
    let note = '';
    if (enabled) {
      await act(ed, `${ins.label} 실행`, async () => {
        await clickRibbon(ed, ins.id, ins.tab);
        await sleep(400);
        if (ins.dialog) note = (await confirmDialog(ed)) ?? '';
      });
    }
    const after = await bodyPrint(ed);
    // 각주 편집에서 각주를 넣으면 본문 각주 참조 문단이 바뀐다 — 그 자체가 결함(한컴: 각주 안의 각주 불가)
    c.eq(after.paras, before.paras, `본문 문단이 바뀌었다(명령 켜짐=${enabled}, 창 ${note})`);
    c.eq(after.ctrls, before.ctrls, '본문 개체가 바뀌었다');
    const m = await modes(ed);
    if (where === 'header') c.ok(m.hf || !enabled, `${ins.label} 뒤 머리말 편집이 풀렸다`);
    // 그 뒤 타자가 문맥 안으로 들어가는가
    const b2 = await bodyPrint(ed);
    await typeText(ed, 'z');
    const a2 = await bodyPrint(ed);
    c.ok(await editorHasFocus(ed), `${ins.label} 뒤 초점이 편집기에 없다`);
    c.eq(a2.paras, b2.paras, `${ins.label} 뒤 친 글자가 본문에 들어갔다`);
    void hfBefore;
    c.done();
  }));
}

export default [
  ...contextTest('header'),
  ...contextTest('footnote'),

  T('수식: 넣기 창을 취소(Esc·취소·×)하면 빈 수식이 남지 않고, 확인하면 남는다 — 닫은 뒤 바로 타자', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'eq');
    const c = new Checks();
    const eqCount = async () => (await listControls(ed, ['equation'])).length;
    for (const how of ['Esc', '취소', '×']) {
      await act(ed, `수식 창 열기(${how})`, async () => { await clickRibbon(ed, 'insert:equation', 'insert'); await sleep(400); });
      c.ok((await ed.page.$('.modal-overlay')) !== null, `수식 창이 열려야 한다(${how})`);
      if (how === 'Esc') await press(ed, 'Escape');
      else {
        const b = await ed.page.evaluate((how) => {
          const ov = [...document.querySelectorAll('.modal-overlay')].pop();
          const el = [...ov.querySelectorAll('button')].find((x) => (how === '×' ? x.classList.contains('dialog-close') : x.textContent.trim() === '취소'));
          const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }, how);
        await ed.page.mouse.click(b.x, b.y);
      }
      await sleep(300);
      c.eq(await eqCount(), 0, `${how} 로 닫으면 빈 수식이 남지 않아야 한다`);
      c.ok(await editorHasFocus(ed), `${how} 로 닫은 뒤 초점이 편집기에`);
    }
    await typeText(ed, 'Z');
    c.eq(await inPage(ed, (ih, wasm) => wasm.getTextRange(0, 0, 0, wasm.getParagraphLength(0, 0))), 'eqZ', '닫은 뒤 친 글자');
    // 확인: 스크립트를 쳐서 넣는다
    await clickRibbon(ed, 'insert:equation', 'insert');
    await sleep(500);
    await ed.page.keyboard.type('a over b');
    await sleep(200);
    const ok = await ed.page.evaluate(() => { const el = [...document.querySelectorAll('.modal-overlay .dialog-btn-primary')].pop(); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await ed.page.mouse.click(ok.x, ok.y);
    await sleep(400);
    c.eq(await eqCount(), 1, '확인하면 수식 1개');
    c.ok(await editorHasFocus(ed), '확인 뒤 초점이 편집기에');
    // (넣기와 스크립트 적용이 기록 두 개로 남는다 — 한컴은 한 번이다. 보고 항목으로 두고 두 번까지 본다)
    for (let i = 0; i < 2 && (await eqCount()) > 0; i++) { await press(ed, 'Control', 'z'); await sleep(300); }
    c.eq(await eqCount(), 0, '되돌리면 수식이 없어진다');
    c.done();
  }),

  T('문맥: 표 칸 안에서 쪽 나누기·단 나누기 — 본문 문단이 쪼개지지 않는다', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'before');
    await press(ed, 'Enter');
    await insertTableGrid(ed, 2, 2);
    const c = new Checks();
    for (const [label, keys] of [['쪽 나누기', ['Control', 'Enter']], ['단 나누기', ['Control', 'Shift', 'Enter']]]) {
      const tbl = (await listControls(ed, ['table']))[0];
      const p = await pageToClient(ed, tbl.page, tbl.x + 20, tbl.y + 8);
      await ed.page.mouse.click(p.x, p.y);
      await sleep(150);
      await typeText(ed, 'ab');
      await press(ed, 'ArrowLeft');
      const before = await bodyPrint(ed);
      const pages0 = await inPage(ed, (ih, wasm) => wasm.pageCount);
      await act(ed, `칸 안 ${label}`, () => press(ed, ...keys));
      const after = await bodyPrint(ed);
      c.eq(after.paras, before.paras, `칸 안 ${label}: 본문 문단이 바뀌면 안 된다(한컴은 칸 안에서 무시)`);
      c.eq(await inPage(ed, (ih, wasm) => wasm.pageCount), pages0, `칸 안 ${label}: 쪽 수가 바뀌면 안 된다`);
      await typeText(ed, 'z');
      c.ok(!(await bodyPrint(ed)).paras.some((x) => x.includes('z')), `칸 안 ${label} 뒤 친 글자가 본문에 들어갔다`);
    }
    c.done();
  }),

  T('문맥: 표 칸 안에서 각주 — 그 칸 문단에 들어간다', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'before');
    await press(ed, 'Enter');
    await insertTableGrid(ed, 2, 2);
    const tbl = (await listControls(ed, ['table']))[0];
    const p = await pageToClient(ed, tbl.page, tbl.x + 20, tbl.y + 8);
    await ed.page.mouse.click(p.x, p.y);
    await sleep(150);
    await typeText(ed, 'cell');
    const pos = await inPage(ed, (ih) => JSON.parse(JSON.stringify(ih.getCursorPosition())));
    const c = new Checks();
    c.ok(pos.parentParaIndex !== undefined, `칸 안에 캐럿이 있어야 한다 ${JSON.stringify(pos)}`);
    const before = await bodyPrint(ed);
    const cellLen0 = await inPage(ed, (ih, wasm, pos) => wasm.getCellParagraphLength(pos.sectionIndex, pos.parentParaIndex, pos.controlIndex, pos.cellIndex, pos.cellParaIndex), pos);
    await act(ed, '칸 안 각주', async () => { await clickRibbon(ed, 'insert:footnote', 'insert'); await sleep(400); });
    const m = await modes(ed);
    const toast = await ed.page.evaluate(() => (document.getElementById('rhwp-toast-container')?.textContent ?? '').trim() || null);
    await typeText(ed, 'FN');
    if (m.fn) await press(ed, 'Escape');
    await sleep(200);
    const after = await bodyPrint(ed);
    const cellLen1 = await inPage(ed, (ih, wasm, pos) => wasm.getCellParagraphLength(pos.sectionIndex, pos.parentParaIndex, pos.controlIndex, pos.cellIndex, pos.cellParaIndex), pos);
    // 한컴은 칸 안에 각주를 넣는다. 엔진 각주 넣기가 본문 문단만 받으므로(미구현), 최소한 엉뚱한 본문 자리에
    // 들어가지 않고 막혔다고 알려야 한다. 칸에 들어가면(구현되면) 그것도 통과.
    c.eq(after.paras, before.paras, '본문 문단(표를 품은 문단 포함)이 바뀌면 안 된다 — 각주가 엉뚱한 본문 자리에 들어갔다');
    const inCell = m.fn && cellLen1 > cellLen0;
    c.ok(inCell || (!m.fn && toast), `칸 안 각주는 칸 문단에 들어가거나, 막혔다고 알려야 한다: 각주 편집=${m.fn}, 칸 길이 ${cellLen0} → ${cellLen1}, 알림 ${JSON.stringify(toast)}`);
    c.done();
  }),
];
