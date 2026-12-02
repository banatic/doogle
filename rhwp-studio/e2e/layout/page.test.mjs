// 쪽 구성 — 머리말/꼬리말(만들기·편집·나가기·지우기), 쪽 번호, 각주/미주, 편집 용지, 다단(적용 범위), 쪽 나누기,
// 큰 문서에서 쪽 설정·다단 같은 일괄 명령의 소요 시간(결함 유형 4).
import {
  T, Checks, inPage, newBlank, sleep, typeText, clickRibbon, act, editorHasFocus, press, undoDepth, saveAndReopen,
  openOverlays, closeAllOverlays, bodyText, pageCount, pageToClient,
} from './lib.mjs';

async function paste(ed, text) {
  await ed.page.evaluate((d) => {
    const dt = new DataTransfer(); dt.setData('text/plain', d);
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
  await sleep(300);
  await ed.alive('붙여 넣기', 120_000);
}

async function hfText(ed, isHeader) {
  return inPage(ed, (ih, wasm, isHeader) => {
    for (const applyTo of [0, 1, 2]) {
      try {
        const j = JSON.parse(wasm.getHeaderFooter(0, isHeader, applyTo));
        if (j && j.ok !== false && (j.exists ?? true)) return { applyTo, raw: JSON.stringify(j).slice(0, 400) };
      } catch { /* 없음 */ }
    }
    return null;
  }, isHeader);
}

async function inHf(ed) { return inPage(ed, (ih) => ih.cursor.isInHeaderFooter()); }
async function inFn(ed) { return inPage(ed, (ih) => ih.cursor.isInFootnote()); }
async function pageDef(ed) { return inPage(ed, (ih, wasm) => JSON.parse(JSON.stringify(wasm.getPageDef(0)))); }
async function colDef(ed, para = null) {
  return inPage(ed, (ih, wasm, para) => JSON.parse(JSON.stringify(para === null ? wasm.getColumnDef(0) : wasm.getColumnDefAt(0, para))), para);
}

/** 대화 상자 확인 */
async function dialogOk(ed) {
  const ok = await ed.page.$('.dialog-wrap .dialog-btn-primary');
  if (!ok) throw new Error('확인 단추 없음');
  await ok.click();
  await sleep(400);
}

export default [
  T('쪽: 머리말 만들기 → 타자 → 나가기(Esc·단추) → 저장·다시 열기 → 지우기 → 되돌리기', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'body');
    const c = new Checks();
    await act(ed, '머리말 만들기', () => clickRibbon(ed, 'page:header-create', 'page'));
    c.ok(await inHf(ed), '머리말 편집에 들어가야 한다');
    c.ok(await editorHasFocus(ed), '머리말 편집 중 초점');
    await typeText(ed, 'HEADER-TEXT');
    // Shift+Esc 는 한컴의 머리말 나가기. Esc 만으로도 나가는지 기록
    await press(ed, 'Escape');
    await sleep(200);
    const afterEsc = await inHf(ed);
    if (afterEsc) await ed.page.evaluate(() => window.rhwpStudio.automation.execute('page:headerfooter-close'));
    await sleep(200);
    c.ok(!(await inHf(ed)), '머리말 편집에서 나와야 한다');
    c.ok(await editorHasFocus(ed), '나온 뒤 초점');
    await typeText(ed, 'B');
    c.eq(await bodyText(ed), 'bodyB', '나온 뒤 친 글자는 본문 끝에');
    const h = await hfText(ed, true);
    c.ok(h && h.raw.includes('HEADER-TEXT'), `머리말 글이 남아야 한다: ${h?.raw}`);
    for (const fmt of ['hwp', 'hwpx']) {
      await saveAndReopen(ed, `hf-${Date.now()}`, fmt);
      const h2 = await hfText(ed, true);
      c.ok(h2 && h2.raw.includes('HEADER-TEXT'), `${fmt} 다시 열기 뒤 머리말: ${h2?.raw}`);
    }
    // 지우기: 머리말에 들어가 page:headerfooter-delete
    await clickRibbon(ed, 'page:header-create', 'page');
    await sleep(300);
    c.ok(await inHf(ed), '다시 머리말 편집');
    const d0 = await undoDepth(ed);
    const r = await ed.page.evaluate(() => window.rhwpStudio.automation.execute('page:headerfooter-delete', {}, { allowDialog: true }));
    await sleep(400);
    await closeAllOverlays(ed);
    c.ok(r.ok, `머리말 지우기 실행: ${JSON.stringify(r)}`);
    const h3 = await hfText(ed, true);
    c.ok(!h3 || !h3.raw.includes('HEADER-TEXT'), `지운 뒤 머리말 글이 없어야 한다: ${h3?.raw}`);
    c.ok(await editorHasFocus(ed), '지운 뒤 초점');
    if ((await undoDepth(ed)) > d0) {
      await press(ed, 'Control', 'z');
      await sleep(300);
      const h4 = await hfText(ed, true);
      c.ok(h4 && h4.raw.includes('HEADER-TEXT'), `되돌리면 머리말이 돌아와야 한다: ${h4?.raw}`);
    } else c.ok(false, '머리말 지우기가 되돌리기 기록에 남지 않는다');
    c.done();
  }),

  T('쪽: 꼬리말에 쪽 번호 넣기 → 쪽마다 번호', async ({ ed }) => {
    await newBlank(ed);
    await paste(ed, Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\n'));
    const c = new Checks();
    const pages = await pageCount(ed);
    c.ok(pages >= 2, `여러 쪽이어야 한다: ${pages}`);
    await act(ed, '꼬리말 만들기', () => clickRibbon(ed, 'page:footer-create', 'page'));
    c.ok(await inHf(ed), '꼬리말 편집');
    const r = await ed.page.evaluate(() => window.rhwpStudio.automation.execute('page:insert-field-pagenum'));
    c.ok(r.ok, `쪽 번호 필드 넣기 ${JSON.stringify(r)}`);
    await sleep(300);
    await ed.page.evaluate(() => window.rhwpStudio.automation.execute('page:headerfooter-close'));
    await sleep(300);
    const f = await hfText(ed, false);
    c.ok(!!f, `꼬리말이 있어야 한다: ${f?.raw}`);
    c.ok(await editorHasFocus(ed), '나온 뒤 초점');
    c.done();
  }),

  T('쪽: 각주·미주 넣기 → 타자 → 나가기 → 저장·다시 열기 → 되돌리기', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'note here');
    const c = new Checks();
    await act(ed, '각주', () => clickRibbon(ed, 'insert:footnote', 'insert'));
    c.ok(await inFn(ed), '각주 편집에 들어가야 한다');
    await typeText(ed, 'FOOT');
    await press(ed, 'Escape');
    await sleep(200);
    if (await inFn(ed)) await ed.page.evaluate(() => window.rhwpStudio.automation.execute('insert:note-close'));
    c.ok(!(await inFn(ed)), '각주에서 나와야 한다');
    c.ok(await editorHasFocus(ed), '나온 뒤 초점');
    await typeText(ed, 'X');
    const t = await bodyText(ed);
    c.ok(t.endsWith('X') && t.startsWith('note here'), `나온 뒤 친 글자는 본문 각주 뒤에: ${JSON.stringify(t)}`);
    const fnInfo = async () => inPage(ed, (ih, wasm) => {
      for (const c of wasm.getPageControlLayout(0).controls) void c;
      // 본문 0문단의 각주 찾기: 컨트롤 0..4
      for (let ci = 0; ci < 6; ci++) { try { const i = wasm.getFootnoteInfo(0, 0, ci); if (i.ok) return i; } catch { /* */ } }
      return null;
    });
    const f1 = await fnInfo();
    c.ok(f1 && f1.texts.join('').includes('FOOT'), `각주 글: ${JSON.stringify(f1)}`);
    for (const fmt of ['hwp', 'hwpx']) {
      await saveAndReopen(ed, `fn-${Date.now()}`, fmt);
      const f2 = await fnInfo();
      c.ok(f2 && f2.texts.join('').includes('FOOT'), `${fmt} 다시 열기 뒤 각주: ${JSON.stringify(f2)}`);
    }
    // 미주
    const p = await pageToClient(ed, 0, 300, 110);
    await ed.page.mouse.click(p.x, p.y);
    await press(ed, 'End');
    const d0 = await undoDepth(ed);
    await act(ed, '미주', () => clickRibbon(ed, 'insert:endnote', 'insert'));
    c.ok(await inFn(ed), '미주 편집에 들어가야 한다');
    await typeText(ed, 'END');
    await press(ed, 'Escape');
    await sleep(200);
    if (await inFn(ed)) await ed.page.evaluate(() => window.rhwpStudio.automation.execute('insert:note-close'));
    for (let i = 0; i < 10 && (await undoDepth(ed)) > d0; i++) { await press(ed, 'Control', 'z'); await sleep(150); }
    c.ok(!(await inFn(ed)), '되돌린 뒤 미주 편집이 아니어야 한다');
    c.done();
  }),

  T('쪽: 편집 용지 — 가로 방향·여백 바꾸기 → 되돌리기 → 저장·다시 열기', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'paper');
    const c = new Checks();
    const p0 = await pageDef(ed);
    await clickRibbon(ed, 'page:setup', 'page');
    await sleep(400);
    c.ok((await openOverlays(ed)).length > 0, '편집 용지 창이 열려야 한다');
    // 가로 방향 라디오 / 단추
    const land = await ed.page.evaluate(() => {
      const el = [...document.querySelectorAll('.dialog-wrap label, .dialog-wrap button')].find((x) => /가로/.test(x.textContent) && x.getBoundingClientRect().width > 0);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    c.ok(!!land, '가로 방향 선택지가 있어야 한다');
    if (land) await ed.page.mouse.click(land.x, land.y);
    await dialogOk(ed);
    await ed.alive('편집 용지 확인');
    const p1 = await pageDef(ed);
    c.ok(p1.landscape === true || p1.width > p1.height || p1.landscape !== p0.landscape, `가로가 되어야 한다: ${JSON.stringify(p0)} → ${JSON.stringify(p1)}`);
    c.ok(await editorHasFocus(ed), '확인 뒤 초점');
    await press(ed, 'Control', 'z');
    await sleep(400);
    c.eq(await pageDef(ed), p0, '되돌리면 처음 용지');
    await press(ed, 'Control', 'y');
    await sleep(400);
    c.eq(await pageDef(ed), p1, '다시 하기');
    for (const fmt of ['hwp', 'hwpx']) {
      await saveAndReopen(ed, `paper-${Date.now()}`, fmt);
      const p2 = await pageDef(ed);
      c.ok(p2.width === p1.width && p2.height === p1.height && p2.landscape === p1.landscape, `${fmt} 다시 열기 뒤 용지 같음: ${JSON.stringify(p2)} vs ${JSON.stringify(p1)}`);
    }
    c.done();
  }),

  T('쪽: 다단 둘·셋·하나 → 되돌리기 / 단 나누기 / 쪽 나누기', async ({ ed }) => {
    await newBlank(ed);
    await paste(ed, Array.from({ length: 30 }, (_, i) => `column line ${i}`).join('\n'));
    const c = new Checks();
    const d0 = await colDef(ed);
    await act(ed, '다단 둘', () => clickRibbon(ed, 'page:col-2', 'page'));
    c.eq((await colDef(ed)).columnCount, 2, '둘');
    await act(ed, '다단 셋', () => clickRibbon(ed, 'page:col-3', 'page'));
    c.eq((await colDef(ed)).columnCount, 3, '셋');
    await press(ed, 'Control', 'z'); await sleep(300);
    c.eq((await colDef(ed)).columnCount, 2, '되돌리면 둘');
    await press(ed, 'Control', 'z'); await sleep(300);
    c.eq((await colDef(ed)).columnCount, d0.columnCount, '한 번 더 되돌리면 처음');
    const pc0 = await pageCount(ed);
    await act(ed, 'Ctrl+Enter 쪽 나누기', () => press(ed, 'Control', 'Enter'));
    c.eq(await pageCount(ed), pc0 + 1, '쪽 나누기로 쪽이 하나 는다');
    await press(ed, 'Control', 'z'); await sleep(300);
    c.eq(await pageCount(ed), pc0, '되돌리면 쪽 수 처음');
    c.done();
  }),

  T('쪽: 다단 설정 창 — 적용 범위(새 다단으로) → 그 문단부터만 다단, 앞 문단은 그대로', async ({ ed }) => {
    await newBlank(ed);
    await paste(ed, Array.from({ length: 20 }, (_, i) => `para ${i}`).join('\n'));
    const c = new Checks();
    // 10번째 문단으로
    await press(ed, 'Control', 'Home');
    for (let i = 0; i < 10; i++) await press(ed, 'ArrowDown');
    const para = (await inPage(ed, (ih) => ih.getCursorPosition())).paragraphIndex;
    await clickRibbon(ed, 'page:col-settings', 'page');
    await sleep(400);
    const opts = await ed.page.evaluate(() => {
      const dlg = document.querySelector('.dialog-wrap');
      const sels = [...dlg.querySelectorAll('select')].map((s) => ({ opts: [...s.options].map((o) => `${o.value}:${o.textContent.trim()}`) }));
      return { sels, text: dlg.textContent.slice(0, 300) };
    });
    // 단 개수 2 로: 숫자 칸 첫째 또는 '둘' 단추
    const two = await ed.page.evaluate(() => {
      const dlg = document.querySelector('.dialog-wrap');
      const b = [...dlg.querySelectorAll('button, label')].find((x) => /^둘$|^2단$|둘/.test(x.textContent.trim()) && x.getBoundingClientRect().width > 0);
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    void two;
    // 단 개수 칸(첫 숫자 칸): 칸 왼쪽을 눌러 초점(오른쪽 끝은 위·아래 화살표라 값이 바뀐다) → 전부 골라 2
    const num = await ed.page.$('.dialog-wrap input[type="number"]');
    const nb = await num.boundingBox();
    await ed.page.mouse.click(nb.x + 8, nb.y + nb.height / 2);
    await press(ed, 'Control', 'a');
    await ed.page.keyboard.type('2');
    c.eq(await num.evaluate((e) => e.value), '2', '단 개수 칸 값');
    // 적용 범위 select 에서 '새 다단' 고르기
    const applied = await ed.page.evaluate(() => {
      const dlg = document.querySelector('.dialog-wrap');
      for (const s of dlg.querySelectorAll('select')) {
        const o = [...s.options].find((x) => /새 다단/.test(x.textContent));
        if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return o.textContent.trim(); }
      }
      return null;
    });
    c.ok(!!applied, `적용 범위에 '새 다단으로' 가 있어야 한다: ${JSON.stringify(opts)}`);
    await dialogOk(ed);
    await ed.alive('다단 설정 확인');
    const before = await colDef(ed, Math.max(0, para - 2));
    const at = await colDef(ed, para);
    c.eq(at.columnCount, 2, `커서 문단(${para})부터 2단`);
    c.eq(before.columnCount, 1, `앞 문단(${para - 2})은 1단 그대로`);
    c.ok(await editorHasFocus(ed), '확인 뒤 초점');
    c.done();
  }),

  T('쪽: 큰 문서(1500문단) — 편집 용지·다단·쪽 테두리·머리말이 멈추지 않는다', async ({ ed }) => {
    await newBlank(ed);
    // 기준: 빈 문서에서 다단 둘 소요
    let t0 = Date.now();
    await clickRibbon(ed, 'page:col-2', 'page');
    await ed.alive('작은 문서 다단');
    const small = Date.now() - t0;
    await press(ed, 'Control', 'z');
    await paste(ed, Array.from({ length: 1500 }, (_, i) => `${i} 가나다라마바사 The quick brown fox jumps`).join('\n'));
    const c = new Checks();
    const pages = await pageCount(ed);
    const timings = {};
    const run = async (label, fn) => {
      const t = Date.now();
      await fn();
      await ed.alive(label, 120_000);
      timings[label] = Date.now() - t;
    };
    await run('다단 둘', () => clickRibbon(ed, 'page:col-2', 'page'));
    await run('다단 하나', () => clickRibbon(ed, 'page:col-1', 'page'));
    await run('편집 용지 가로', async () => {
      await clickRibbon(ed, 'page:setup', 'page');
      await sleep(300);
      const land = await ed.page.evaluate(() => { const el = [...document.querySelectorAll('.dialog-wrap label, .dialog-wrap button')].find((x) => /가로/.test(x.textContent) && x.getBoundingClientRect().width > 0); const r = el?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; });
      if (land) await ed.page.mouse.click(land.x, land.y);
      await dialogOk(ed);
    });
    await run('되돌리기(용지)', () => press(ed, 'Control', 'z'));
    await run('머리말 만들기·나가기', async () => {
      await clickRibbon(ed, 'page:header-create', 'page');
      await typeText(ed, 'H');
      await ed.page.evaluate(() => window.rhwpStudio.automation.execute('page:headerfooter-close'));
    });
    await run('쪽 맞춤', () => clickRibbon(ed, 'view:zoom-fit-page', 'view'));
    await run('100%', () => clickRibbon(ed, 'view:zoom-100', 'view'));
    console.log(`    [측정] ${pages}쪽, 빈 문서 다단 ${small}ms, ${JSON.stringify(timings)}`);
    for (const [k, v] of Object.entries(timings)) c.ok(v < Math.max(15_000, small * 40), `${k}: ${v}ms — 큰 문서에서 너무 느리다(빈 문서 다단 ${small}ms)`);
    c.done();
  }, { timeoutMs: 15 * 60_000 }),
];
