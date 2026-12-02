// 창·차림표를 닫은 뒤 초점(결함 유형 2) — 모든 대화 상자를 열고 Esc / 취소 / × / 확인 으로 각각 닫은 뒤
// 바로 친 글자가 문서에 들어가는지 본다. 리본 차림표(장평·자간, 더보기)·명령 입력(Ctrl+/)·오른쪽 단추 차림표도 본다.
import {
  T, Checks, inPage, newBlank, sleep, typeText, clickRibbon, openRibbonTab, editorHasFocus, activeDesc, openOverlays,
  realErrors, pageToClient, insertTableGrid, listControls,
} from './lib.mjs';

// 대화 상자를 여는 명령 — [명령, 리본 탭(없으면 디스패처로 연다)]
const DIALOGS = [
  ['format:char-shape', 'format'], ['format:para-shape', 'format'], ['format:para-num-shape', 'format'],
  ['format:bullet-shape', 'format'], ['format:style-dialog', 'format'],
  ['page:setup', 'page'], ['page:page-border', 'page'], ['page:col-settings', 'page'], ['page:section-settings', 'page'],
  ['page:new-page-num', 'page'],
  ['insert:endnote-shape', 'insert'], ['insert:symbols', 'insert'], ['insert:bookmark', 'insert'],
  ['insert:hyperlink', 'insert'], ['insert:field', 'insert'], ['insert:equation', 'insert'],
  ['view:zoom-dialog', 'view'], ['view:grid-settings', null],
  ['tool:options', 'tool'], ['edit:goto', 'edit'], ['edit:find-replace', 'edit'], ['edit:find', 'edit'],
  ['edit:compare-documents', 'review'], ['edit:document-history', 'review'],
  ['file:about', null], ['file:page-setup', null],
];

const METHODS = ['Esc', '취소', '×', '확인'];

async function bodyAll(ed) {
  return inPage(ed, (ih, wasm) => {
    let t = '';
    const n = wasm.getParagraphCount(0);
    for (let p = 0; p < n; p++) { const len = wasm.getParagraphLength(0, p); t += (len ? wasm.getTextRange(0, p, 0, len) : '') + '\n'; }
    return t;
  });
}

/** 제일 위에 떠 있는 창 안에서 글자(또는 ×)가 맞는 단추를 찾는다. */
async function topDialogButton(ed, method) {
  return ed.page.evaluate((method) => {
    const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden'; };
    const roots = [...document.querySelectorAll('.modal-overlay, .compare-dialog, .find-dialog, [role="dialog"], .dialog-wrap')].filter(vis);
    const root = roots[roots.length - 1];
    if (!root) return { none: true };
    const btns = [...root.querySelectorAll('button')].filter(vis);
    let b;
    if (method === '×') b = btns.find((x) => x.classList.contains('dialog-close') || ['×', '✕', '✖'].includes(x.textContent.trim()) || /닫기/.test(x.getAttribute('aria-label') ?? ''));
    else if (method === '취소') b = btns.find((x) => ['취소', '닫기'].includes(x.textContent.trim()));
    else if (method === '확인') b = btns.find((x) => x.classList.contains('dialog-btn-primary')) ?? btns.find((x) => ['확인', '설정', '넣기', '적용', '바꾸기', '만들기'].includes(x.textContent.trim()));
    if (!b) return { missing: true, labels: btns.map((x) => x.textContent.trim().slice(0, 8)).join('|') };
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, t: b.textContent.trim().slice(0, 10) };
  }, method);
}

async function openDialog(ed, id, tab) {
  if (tab) await clickRibbon(ed, id, tab);
  else await ed.page.evaluate((id) => window.rhwpStudio.automation.execute(id, {}, { allowDialog: true }), id);
  await sleep(400);
}

async function ensureBodyCaret(ed) {
  const f = await editorHasFocus(ed);
  if (!f) {
    const p = await pageToClient(ed, 0, 300, 110);
    await ed.page.mouse.click(p.x, p.y);
    await ed.page.keyboard.press('End');
    await sleep(100);
  }
}

export default [
  T('초점: 모든 대화 상자 — Esc·취소·×·확인으로 닫은 뒤 바로 타자', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'abc');
    const fails = [];
    const table = [];
    for (const [id, tab] of DIALOGS) {
      for (const method of METHODS) {
        await ensureBodyCaret(ed);
        // 앞 단계의 흔적(확인으로 넣은 수식 등)은 되돌리지 않고 글자 수만 본다
        await openDialog(ed, id, tab);
        const opened = (await openOverlays(ed)).length > 0;
        if (!opened) { table.push(`${id}\t${method}\t창 안 뜸`); fails.push(`${id}: 창이 뜨지 않음`); break; }
        let how = method;
        if (method === 'Esc') {
          // 창이 떠 있는 동안 친 글자는 뒤의 문서에 들어가면 안 된다(모달)
          const tb = await bodyAll(ed);
          await ed.page.keyboard.type('Z');
          await sleep(150);
          if ((await bodyAll(ed)) !== tb && id !== 'format:bullet-shape' /* 판(팝업)은 모달이 아니다 */) fails.push(`${id}: 창이 떠 있는 동안 친 글자가 뒤의 문서에 들어감 — 초점 ${await activeDesc(ed)}`);
          await ed.page.keyboard.press('Escape');
        } else {
          const b = await topDialogButton(ed, method);
          if (b.missing || b.none) { table.push(`${id}\t${method}\t단추 없음(${b.labels ?? ''})`); await ed.page.keyboard.press('Escape'); await sleep(200); await ed.page.keyboard.press('Escape'); await sleep(200); continue; }
          how = `${method}(${b.t})`;
          await ed.page.mouse.click(b.x, b.y);
        }
        await sleep(350);
        await ed.alive(`${id} ${method}`);
        // 확인 뒤 다른 창(확인 질문 등)이 뜨면 기록하고 Esc
        const left = await openOverlays(ed);
        if (left.length) {
          table.push(`${id}\t${how}\t닫히지 않음 ${JSON.stringify(left.map((x) => x.title))}`);
          if (method !== '확인') fails.push(`${id} ${how}: 창이 닫히지 않음`);
          for (let i = 0; i < 3 && (await openOverlays(ed)).length; i++) { await ed.page.keyboard.press('Escape'); await sleep(200); }
          continue;
        }
        const ae = await activeDesc(ed);
        const t0 = await bodyAll(ed);
        await ed.page.keyboard.type('Q');
        await sleep(200);
        const t1 = await bodyAll(ed);
        const typed = t1.length > t0.length || t1 !== t0;
        table.push(`${id}\t${how}\t${typed ? '타자 됨' : `타자 안 됨(초점 ${ae})`}`);
        if (!typed) fails.push(`${id} ${how} 뒤 타자가 문서에 안 들어감 — 초점 ${ae}`);
        const errs = realErrors(ed.takeConsoleErrors());
        if (errs.length) fails.push(`${id} ${how}: 콘솔 오류 ${errs.join(' / ').slice(0, 300)}`);
      }
    }
    console.log(table.join('\n'));
    if (fails.length) throw new Error(`${fails.length}건\n  - ${fails.join('\n  - ')}`);
  }, { timeoutMs: 20 * 60_000 }),

  T('초점: 리본 차림표(장평·자간·더보기) — 마우스로 열고 Esc 로 닫은 뒤 바로 타자', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'abc');
    const fails = [];
    for (const tab of ['edit', 'view', 'insert', 'format', 'page', 'tool']) {
      await openRibbonTab(ed, tab);
      const menus = await ed.page.evaluate((tab) => [...document.querySelectorAll(`#dg-rpanel-${tab} button[aria-haspopup]`)]
        .filter((b) => b.getBoundingClientRect().width > 0)
        .map((b, i) => { b.setAttribute('data-e2e-pop', `${tab}-${i}`); return `${tab}-${i}|${b.getAttribute('aria-label') ?? b.textContent.trim()}`; }), tab);
      for (const m of menus) {
        const [key, label] = m.split('|');
        await ensureBodyCaret(ed);
        await openRibbonTab(ed, tab);
        const r = await ed.page.$eval(`[data-e2e-pop="${key}"]`, (b) => { const q = b.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; });
        await ed.page.mouse.click(r.x, r.y);
        await sleep(250);
        const open = await ed.page.evaluate(() => !!document.querySelector('.dg-popup'));
        if (!open) { fails.push(`[${tab}] ${label}: 차림표가 안 열림`); continue; }
        await ed.page.keyboard.press('Escape');
        await sleep(200);
        const ae = await activeDesc(ed);
        const t0 = await bodyAll(ed);
        await ed.page.keyboard.type('Q');
        await sleep(200);
        const t1 = await bodyAll(ed);
        if (t1 === t0) fails.push(`[${tab}] ${label}: 마우스로 연 차림표를 Esc 로 닫은 뒤 타자가 문서에 안 들어감 — 초점 ${ae}`);
      }
    }
    if (fails.length) throw new Error(`${fails.length}건\n  - ${fails.join('\n  - ')}`);
  }),

  T('초점: 서식 탭 글머리표 모양·입력 탭 도형 — 판이 누른 단추 곁에 뜨고, Esc 로 닫히고, 닫은 뒤 바로 타자', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'abc');
    const c = new Checks();
    for (const [id, tab, sel] of [['format:bullet-shape', 'format', '.bullet-popup'], ['insert:shape', 'insert', '.shape-picker']]) {
      await ensureBodyCaret(ed);
      await clickRibbon(ed, id, tab);
      await sleep(300);
      const info = await ed.page.evaluate((id, tab, sel) => {
        const p = document.querySelector(sel);
        const b = [...document.querySelectorAll(`#dg-rpanel-${tab} [data-cmd="${id}"]`)].find((x) => x.getBoundingClientRect().width > 0);
        if (!p) return null;
        const pr = p.getBoundingClientRect(); const br = b.getBoundingClientRect();
        return { dx: Math.round(pr.left - br.left), dy: Math.round(pr.top - br.bottom), w: pr.width };
      }, id, tab, sel);
      c.ok(!!info, `${id}: 판이 떠야 한다`);
      if (!info) continue;
      c.ok(Math.abs(info.dx) < 120 && info.dy > -10 && info.dy < 60, `${id}: 판이 누른 단추 곁에 떠야 한다 — 단추 기준 (${info.dx}, ${info.dy})`);
      await ed.page.keyboard.press('Escape');
      await sleep(200);
      c.ok(!(await ed.page.evaluate((sel) => !!document.querySelector(sel), sel)), `${id}: Esc 로 판이 닫혀야 한다`);
      await ed.page.evaluate((sel) => document.querySelector(sel)?.remove(), sel);
      const t0 = await bodyAll(ed);
      await ed.page.keyboard.type('Q');
      await sleep(200);
      c.ok((await bodyAll(ed)) !== t0, `${id}: 닫은 뒤 타자가 문서에 안 들어감 — 초점 ${await activeDesc(ed)}`);
    }
    c.done();
  }),

  // 크롤(표 칸)에서 드러남: 표 만들기 격자 판이 초점을 받지 않아 Esc 가 판에 닿지 않았다 — 판이 열린 채 남고,
  // 다음에 누른 '더보기'가 판의 투명 덮개에 먹혀 차림표가 열리지 않았다.
  T('초점: 표 칸 — 더보기 > 표 만들기 격자 판이 Esc 로 닫히고, 닫은 뒤 바로 타자·더보기가 열린다', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'before');
    await ed.page.keyboard.press('Enter');
    await insertTableGrid(ed, 3, 3);
    const tbl = (await listControls(ed, ['table']))[0];
    const p = await pageToClient(ed, tbl.page, tbl.x + 20, tbl.y + 8);
    await ed.page.mouse.click(p.x, p.y);
    await sleep(150);
    await typeText(ed, 'cell');
    const c = new Checks();
    const caret = () => inPage(ed, (ih) => { const q = ih.getCursorPosition(); return { inCell: q.parentParaIndex != null, off: q.charOffset }; });
    const moreBox = () => ed.page.evaluate(() => {
      const b = [...document.querySelectorAll('#dg-rpanel-table button[aria-haspopup]')].find((x) => /더보기/.test(x.getAttribute('aria-label') ?? x.textContent) && x.getBoundingClientRect().width > 0);
      const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await openRibbonTab(ed, 'table');
    let mb = await moreBox();
    await ed.page.mouse.click(mb.x, mb.y);
    await sleep(250);
    const it = await ed.page.evaluate(() => { const el = [...document.querySelectorAll('.dg-popup .dg-popup-item')].find((x) => /^표 만들기/.test(x.textContent.trim())); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    c.ok(!!it, '더보기 차림표에 「표 만들기」가 있어야 한다');
    if (it) {
      await ed.page.mouse.click(it.x, it.y);
      await sleep(300);
      const gridOpen = () => ed.page.evaluate(() => !!document.querySelector('div[data-row="0"][data-col="0"]')?.isConnected && document.querySelector('div[data-row="0"][data-col="0"]').getBoundingClientRect().width > 0);
      c.ok(await gridOpen(), '표 만들기 격자 판이 떠야 한다');
      await ed.page.keyboard.press('Escape');
      await sleep(200);
      c.ok(!(await gridOpen()), `Esc 로 격자 판이 닫혀야 한다 — 초점 ${await activeDesc(ed)}`);
      const a0 = await caret();
      await ed.page.keyboard.type('Q');
      await sleep(200);
      const a1 = await caret();
      c.ok(a1.inCell && a1.off === a0.off + 1, `닫은 뒤 친 글자가 표 칸에 들어가야 한다 — 전 ${JSON.stringify(a0)} 뒤 ${JSON.stringify(a1)}, 초점 ${await activeDesc(ed)}`);
      mb = await moreBox();
      await ed.page.mouse.click(mb.x, mb.y);
      await sleep(250);
      c.ok(await ed.page.evaluate(() => document.querySelectorAll('.dg-popup .dg-popup-item').length > 0), '이어서 누른 「더보기」 차림표가 열려야 한다');
      await ed.page.keyboard.press('Escape');
    }
    c.done();
  }),

  T('전수: 상태 표시줄의 모든 단추 — 멈춤·오류 없음, 누른 뒤(창은 Esc) 바로 타자', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'abc');
    const fails = [];
    const btns = await ed.page.evaluate(() => [...document.querySelectorAll('#status-bar button, #status-bar [role="button"], #status-bar select')]
      .filter((b) => b.getBoundingClientRect().width > 0)
      .map((b, i) => { b.setAttribute('data-e2e-sb', String(i)); return `${i}|${b.tagName}|${(b.getAttribute('aria-label') || b.title || b.textContent || '').trim().slice(0, 20)}`; }));
    console.log(`    상태 표시줄 단추 ${btns.length}개: ${btns.join(', ')}`);
    for (const b of btns) {
      const [i, tag, label] = b.split('|');
      if (tag === 'SELECT') continue;
      if (/저장|인쇄/.test(label)) continue; // 파일 영역
      if (/^AI 서비스/.test(label)) continue; // 사이드바를 열고 그 입력 칸에 초점을 주는 것이 의도된 동작
      await ensureBodyCaret(ed);
      const r = await ed.page.$eval(`[data-e2e-sb="${i}"]`, (x) => { const q = x.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; }).catch(() => null);
      if (!r) continue;
      await ed.page.mouse.click(r.x, r.y);
      await sleep(400);
      await ed.alive(`상태 표시줄 ${label}`);
      for (let k = 0; k < 3 && (await openOverlays(ed)).length; k++) { await ed.page.keyboard.press('Escape'); await sleep(200); }
      if ((await openOverlays(ed)).length) fails.push(`${label}: 뜬 창이 Esc 로 안 닫힘 ${JSON.stringify(await openOverlays(ed))}`);
      const t0 = await bodyAll(ed);
      await ed.page.keyboard.type('Q');
      await sleep(200);
      if ((await bodyAll(ed)) === t0) fails.push(`${label}: 누른 뒤 타자가 문서에 안 들어감 — 초점 ${await activeDesc(ed)}`);
      const errs = realErrors(ed.takeConsoleErrors());
      if (errs.length) fails.push(`${label}: 콘솔 오류 ${errs.join(' / ').slice(0, 300)}`);
      await ed.page.evaluate(() => window.rhwpStudio.automation.execute('view:zoom-100'));
    }
    if (fails.length) throw new Error(`${fails.length}건\n  - ${fails.join('\n  - ')}`);
  }),

  T('초점: 파일 백스테이지 — 빈 곳을 누른 뒤에도 Esc 로 닫히고, 닫은 뒤 바로 타자', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'abc');
    const c = new Checks();
    for (const clickInside of [false, true]) {
      const tab = await ed.page.$eval('#dg-tab-file', (b) => { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await ed.page.mouse.click(tab.x, tab.y);
      await sleep(400);
      const open = await ed.page.evaluate(() => !!document.querySelector('.dg-backstage'));
      c.ok(open, '파일 탭을 누르면 백스테이지가 열려야 한다');
      if (!open) break;
      if (clickInside) {
        // 오른쪽 넓은 영역의 빈 곳
        const p = await ed.page.evaluate(() => { const m = document.querySelector('.dg-bs-main'); const r = m.getBoundingClientRect(); return { x: r.right - 30, y: r.bottom - 30 }; });
        await ed.page.mouse.click(p.x, p.y);
        await sleep(200);
      }
      await ed.page.keyboard.press('Escape');
      await sleep(300);
      const still = await ed.page.evaluate(() => !!document.querySelector('.dg-backstage'));
      c.ok(!still, `백스테이지가 Esc 로 닫혀야 한다(${clickInside ? '빈 곳 누른 뒤' : '연 직후'}) — 초점 ${await activeDesc(ed)}`);
      if (still) { await ed.page.evaluate(() => document.querySelector('.dg-bs-back')?.click()); await sleep(300); }
      const t0 = await bodyAll(ed);
      await ed.page.keyboard.type('Q');
      await sleep(200);
      c.ok((await bodyAll(ed)) !== t0, `백스테이지를 닫은 뒤 타자가 문서에 안 들어감(${clickInside ? '빈 곳 누른 뒤' : '연 직후'}) — 초점 ${await activeDesc(ed)}`);
      await ensureBodyCaret(ed);
    }
    c.done();
  }),

  T('초점: 명령 입력(Ctrl+/) — Esc 로 닫은 뒤, 명령을 골라 실행한 뒤 바로 타자', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'abc');
    const c = new Checks();
    await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('/'); await ed.page.keyboard.up('Control');
    await sleep(300);
    c.ok((await openOverlays(ed)).length > 0, '명령 입력 창이 떠야 한다');
    await ed.page.keyboard.press('Escape');
    await sleep(200);
    let t0 = await bodyAll(ed);
    await ed.page.keyboard.type('Q');
    await sleep(200);
    c.ok((await bodyAll(ed)) !== t0, `Esc 로 닫은 뒤 타자 안 됨 — 초점 ${await activeDesc(ed)}`);
    // 명령 골라 실행: "굵게" 처럼 창 없는 명령
    await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('/'); await ed.page.keyboard.up('Control');
    await sleep(300);
    await ed.page.keyboard.type('100%');
    await sleep(200);
    await ed.page.keyboard.press('Enter');
    await sleep(400);
    t0 = await bodyAll(ed);
    await ed.page.keyboard.type('W');
    await sleep(200);
    c.ok((await bodyAll(ed)) !== t0, `명령 입력에서 명령을 실행한 뒤 타자 안 됨 — 초점 ${await activeDesc(ed)}`);
    c.done();
  }),
];
