// 명령 전수(스모크 크롤) — 리본의 모든 탭·모든 단추, 단추 차림표·'더보기' 차림표의 모든 항목을 마우스로 누르고,
// 리본·차림표에 없는 등록 명령은 디스패처(메뉴와 같은 길)로 실행한다. 명령마다:
//   (a) 멈춤 없음(alive)  (b) 콘솔 오류 없음  (c) 아무 변화 없는 "죽은 단추" 후보 기록
//   (d) 뜬 창·차림표를 Esc 로 닫은 뒤 바로 친 글자가 문서에 들어가는가
// 결과는 .out/crawl-<문맥>.json 에 명령별로 남긴다(보고용 표의 원자료).
//
// 문맥: 빈 문서 본문(글 한 줄) / 표 칸 안 / 도형 고른 상태
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  T, OUT_DIR, inPage, newBlank, clickBody, sleep, waitFor, realErrors, takeLongTasks, typeText, pageToClient,
  openRibbonTab, listControls, insertTableGrid,
} from './lib.mjs';

// 크롤에서 누르지 않는 것 — 다른 영역(파일·문서 탭·그림)이 맡거나, 브라우저 밖 창(파일 고르기·인쇄)을 띄운다.
const SKIP = new Set([
  'file:new-doc', 'file:open', 'file:open-recent', 'file:clear-recent', 'file:save', 'file:save-as', 'file:save-as-hwp',
  'file:save-as-hwpx', 'file:print', 'file:print-to-pdf', 'file:export-doc', 'file:export-html',
  'ext:doogle.tab-close', 'ext:doogle.tab-next', 'ext:doogle.tab-prev', 'ext:doogle.split-down', 'ext:doogle.split-right',
  'insert:image', // 그림 영역
  'view:skin-default', 'view:skin-flat', 'view:skin-oldschool', // 화면 껍질을 통째로 바꾼다 — 따로 본다
]);

/** 페이지 안 상태 지문 — 명령 전후를 견줘 "아무 변화 없음"을 가린다. */
async function sig(ed) {
  return inPage(ed, (ih, wasm) => {
    let text = '';
    try {
      const secs = wasm.getSectionCount();
      for (let s = 0; s < secs; s++) {
        const n = wasm.getParagraphCount(s);
        for (let p = 0; p < n; p++) { const len = wasm.getParagraphLength(s, p); text += (len ? wasm.getTextRange(s, p, 0, len) : '') + '\n'; }
      }
    } catch { text = '(읽기 실패)'; }
    const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    const overlays = [];
    for (const s of ['.modal-overlay', '.dialog-wrap', '.dg-popup', '.context-menu', '[role="dialog"]', '[role="menu"]', '.cp-overlay', '.find-dialog', '.compare-dialog', '.shape-picker', '.dg-toast', '.toast']) {
      for (const el of document.querySelectorAll(s)) if (vis(el)) overlays.push(s);
    }
    let ctx = {};
    try { ctx = window.rhwpStudio.automation.getContext(); } catch { /* */ }
    const pos = (() => { try { return JSON.stringify(ih.getCursorPosition()); } catch { return ''; } })();
    let docInfo = '';
    try { docInfo = JSON.stringify(wasm.getPageDef?.(0) ?? ''); } catch { /* */ }
    const cur = ih.cursor;
    return {
      undo: ih.history?.undoStack?.length ?? -1,
      redo: ih.history?.redoStack?.length ?? -1,
      textLen: text.length, text: text.slice(0, 2000),
      pages: wasm.pageCount,
      zoom: ih.viewportManager?.getZoom?.(),
      ctx: JSON.stringify(ctx),
      overlays: [...new Set(overlays)],
      theme: document.documentElement.className + '|' + (document.documentElement.dataset.theme ?? '') + '|' + document.body.className,
      scrollTop: ih.container?.scrollTop,
      actives: document.querySelectorAll('.active,[aria-pressed="true"],[aria-checked="true"]').length,
      pos, docInfo,
      modes: {
        hf: !!cur?.isInHeaderFooter?.(), fn: !!cur?.isInFootnote?.(),
        img: !!ih.imagePlacementMode, tb: !!ih.textboxPlacementMode, conn: !!ih.connectorDrawingMode, poly: !!ih.polygonDrawingMode,
        pic: !!cur?.isInPictureObjectSelection?.(), tblObj: !!cur?.isInTableObjectSelection?.(), cellSel: !!ih.isInCellSelectionMode?.(),
        sel: !!cur?.hasSelection?.(),
      },
      sidebar: !document.getElementById('side-panel-host')?.hidden,
      ribbonClass: document.querySelector('.dg-ribbon, #dg-ribbon')?.className ?? '',
      dirty: window.__docHub?.focused?.state?.isDirty?.() ?? null,
      focus: document.activeElement === ih.textarea,
      ae: `${document.activeElement?.tagName}.${String(document.activeElement?.className ?? '').slice(0, 40)}`,
    };
  });
}

function diffKeys(a, b) {
  const out = [];
  for (const k of Object.keys(a)) {
    if (k === 'focus' || k === 'ae') continue;
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.push(k);
  }
  return out;
}

/** 떠 있는 창·차림표를 사용자처럼 닫는다: Esc 최대 3번 → 그래도 남으면 취소/닫기/× 단추. */
async function closeOverlays(ed) {
  const how = [];
  for (let i = 0; i < 3; i++) {
    const s = await sig(ed);
    const busy = s.overlays.filter((o) => o !== '.dg-toast' && o !== '.toast').length > 0 || s.modes.img || s.modes.tb || s.modes.conn || s.modes.poly;
    if (!busy) return { closed: true, how };
    await ed.page.keyboard.press('Escape');
    how.push('Esc');
    await sleep(200);
  }
  const s = await sig(ed);
  if (s.overlays.filter((o) => o !== '.dg-toast' && o !== '.toast').length === 0) return { closed: true, how };
  // 단추로 닫기
  const clicked = await ed.page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    // 맨 위 창 안의 닫기 단추만 — 아무 단추나 누르면 엉뚱한 명령이 돈다
    const tops = [...document.querySelectorAll('.modal-overlay, .compare-dialog, .find-dialog, [role="dialog"], .cp-overlay')].filter(vis);
    const top = tops[tops.length - 1];
    if (!top) return null;
    const cands = [...top.querySelectorAll('.dialog-close, button')].filter(vis).reverse();
    const b = cands.find((x) => x.classList.contains('dialog-close') || ['취소', '닫기', '×', '✕'].includes(x.textContent.trim()) || x.getAttribute('aria-label') === '닫기');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, t: b.textContent.trim().slice(0, 10) };
  });
  if (clicked) { await ed.page.mouse.click(clicked.x, clicked.y); how.push(`단추:${clicked.t}`); await sleep(250); }
  const s2 = await sig(ed);
  return { closed: s2.overlays.filter((o) => o !== '.dg-toast' && o !== '.toast').length === 0, how, left: s2.overlays };
}

/** 편집 상태를 기준으로 되돌린다(크롤이 앞 명령의 흔적 위에서 돌지 않게). 사용자 동작(키·단추) 위주. */
async function normalize(ed, base) {
  await inPage(ed, (ih) => {
    const cur = ih.cursor;
    const run = (id) => { try { window.rhwpStudio.automation.execute(id, {}, {}); } catch { /* */ } };
    if (cur?.isInHeaderFooter?.()) run('page:headerfooter-close');
    if (cur?.isInFootnote?.()) run('insert:note-close');
    if (ih.viewportManager?.getZoom?.() !== 1) run('view:zoom-100');
    if (window.rhwpStudio.automation.getContext().isFormMode) run('view:form-mode');
  });
  // 되돌리기로 문서를 기준까지
  for (let i = 0; i < 25; i++) {
    const s = await sig(ed);
    if (s.undo <= base.undo) break;
    await inPage(ed, (ih) => { ih.textarea?.focus(); });
    await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('z'); await ed.page.keyboard.up('Control');
    await sleep(80);
  }
}

/** 크롤용 실행기 — 동작 하나를 하고 결과 기록을 돌려준다. */
async function probe(ed, label, doIt, base, { kind }) {
  await takeLongTasks(ed);
  ed.takeConsoleErrors();
  const s0 = await sig(ed);
  const t0 = Date.now();
  let hang = null;
  let threw = null;
  try { await doIt(); } catch (e) { threw = String(e?.message ?? e).slice(0, 200); }
  await sleep(450);
  try { await ed.alive(label, 10_000); } catch (e) { hang = String(e.message); }
  if (hang) return { label, kind, hang, ms: Date.now() - t0 };
  const ms = Date.now() - t0;
  const s1 = await sig(ed);
  const changed = diffKeys(s0, s1);
  const tasks = await takeLongTasks(ed);
  const worst = Math.round(tasks.reduce((m, t) => Math.max(m, t.dur), 0));
  const opened = s1.overlays.filter((o) => !s0.overlays.includes(o));
  const close = await closeOverlays(ed);
  // 닫은 뒤 바로 타자
  const before = await sig(ed);
  await ed.page.keyboard.type('Q');
  await sleep(200);
  const after = await sig(ed);
  const typed = after.undo > before.undo || after.textLen !== before.textLen || after.text !== before.text;
  const typedFocus = before.focus;
  const ae = before.ae;
  if (typed) { await ed.page.keyboard.press('Backspace'); await sleep(100); }
  const errs = realErrors(ed.takeConsoleErrors());
  const rec = {
    label, kind, ms, worst, threw, changed, opened, closed: close.closed, closeHow: close.how, left: close.left,
    typed, typedFocus, ae, errs,
    dead: !threw && changed.length === 0 && opened.length === 0,
  };
  if (process.env.CRAWL_VERBOSE) console.log(`  · ${label} ${ms}ms ${rec.dead ? '무변화' : rec.changed.join(',')} ${rec.closed ? '' : '닫힘X'} ${typed ? '' : '타자X'} ${errs.length ? 'ERR' : ''}`);
  await normalize(ed, base);
  // 닫히지 않은 창이 남았거나 초점이 편집기에 안 돌아오면 다음 명령이 흔들린다 — 본문을 눌러 되살린다.
  const s2 = await sig(ed);
  if (!s2.focus || s2.overlays.length) {
    if (s2.overlays.length) await closeOverlays(ed);
    rec.recovered = true;
  }
  return rec;
}

/**
 * 사용자처럼 누른다 — 누를 자리를 알림(토스트)이 가리고 있으면 사라질 때까지 기다린 뒤 누른다.
 * 앞 명령의 알림(예: 표 칸에서 각주·미주 → "넣을 수 없습니다" 두 개가 쌓임)은 오른쪽 위 리본의 '더보기'를 2.5초 가린다.
 * 기다리지 않고 누르면 알림 본문이 눌려 차림표가 안 열리고 초점이 BODY 로 빠진다 — 사람은 가린 것을 보고 피한다.
 * 알림이 아닌 것이 가리면 기다리지 않는다(진짜 가림은 그대로 실패로 드러나게).
 */
async function clickWhenClear(ed, x, y) {
  const t0 = Date.now();
  for (;;) {
    const cover = await ed.page.evaluate((x, y) => {
      const el = document.elementFromPoint(x, y);
      const t = el?.closest?.('#rhwp-toast-container > *, .dg-toast, .toast');
      return t ? t.textContent.trim().slice(0, 40) : null;
    }, x, y);
    if (!cover) break;
    if (Date.now() - t0 > 10_000) throw new Error(`누를 자리를 알림이 10초 넘게 가림: ${cover}`);
    await sleep(200);
  }
  await ed.page.mouse.click(x, y);
}

/** 리본 탭 하나의 모든 단추(명령 단추·차림표 단추·'더보기')를 전수한다. */
async function crawlRibbon(ed, base, tabs, results, ensureContext) {
  for (const tab of tabs) {
    await ensureContext();
    await openRibbonTab(ed, tab).catch(() => {});
    const buttons = await ed.page.evaluate((tab) => {
      const panel = document.getElementById(`dg-rpanel-${tab}`);
      if (!panel) return [];
      return [...panel.querySelectorAll('button')].map((b, i) => {
        b.setAttribute('data-e2e-btn', `${tab}-${i}`);
        return { key: `${tab}-${i}`, cmd: b.getAttribute('data-cmd'), label: (b.getAttribute('aria-label') || b.title || b.textContent || '').trim().slice(0, 24), popup: b.getAttribute('aria-haspopup') };
      });
    }, tab);
    for (const b of buttons) {
      if (b.cmd && SKIP.has(b.cmd)) { results.push({ label: `[${tab}] ${b.cmd}`, skipped: true }); continue; }
      // 글자 색 단추는 브라우저 고유 색 고르기 창을 띄운다(헤드리스에서 키를 삼킨다) — 따로 본다
      if (/^글자 색/.test(b.label)) { results.push({ label: `[${tab}] ${b.label}`, skipped: true }); continue; }
      await ensureContext();
      await openRibbonTab(ed, tab).catch(() => {});
      const box = await ed.page.evaluate((key) => {
        const el = document.querySelector(`[data-e2e-btn="${key}"]`);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (r.width === 0) return { hidden: true };
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: el.disabled || el.getAttribute('aria-disabled') === 'true' };
      }, b.key);
      const name = `[${tab}] ${b.cmd ?? ''} ${b.label}`.trim();
      if (!box || box.hidden) { results.push({ label: name, hiddenBtn: true }); continue; }
      if (box.disabled) { results.push({ label: name, disabled: true }); continue; }
      if (b.popup) {
        // 차림표 단추: 열어서 항목을 하나씩 누른다
        await clickWhenClear(ed, box.x, box.y);
        await sleep(250);
        const entries = await ed.page.evaluate(() => [...document.querySelectorAll('.dg-popup .dg-popup-item')].map((x) => ({ label: x.textContent.trim().slice(0, 30), disabled: x.getAttribute('aria-disabled') === 'true' })));
        await ed.page.keyboard.press('Escape');
        await sleep(150);
        results.push(await probe(ed, `${name} (차림표 열기)`, async () => { await clickWhenClear(ed, box.x, box.y); await sleep(200); }, base, { kind: 'popup-open' }));
        for (let i = 0; i < entries.length; i++) {
          const en = entries[i];
          if (en.disabled) { results.push({ label: `${name} > ${en.label}`, disabled: true }); continue; }
          if (/^(새 문서|열기|저장|다른 이름|인쇄|PDF|내보내기|최근|끝|닫기|그림$|HTML)/.test(en.label)) { results.push({ label: `${name} > ${en.label}`, skipped: true }); continue; }
          await ensureContext();
          await openRibbonTab(ed, tab).catch(() => {});
          results.push(await probe(ed, `${name} > ${en.label}`, async () => {
            const bb = await ed.page.evaluate((key) => { const el = document.querySelector(`[data-e2e-btn="${key}"]`); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, b.key);
            await clickWhenClear(ed, bb.x, bb.y);
            await sleep(250);
            // 차림표는 최대 520px 에서 스크롤된다 — 사용자처럼 그 항목이 보이게 굴린 뒤 누른다
            const it = await ed.page.evaluate((i) => { const el = document.querySelectorAll('.dg-popup .dg-popup-item')[i]; if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, i);
            if (!it) throw new Error('차림표 항목을 다시 찾지 못함');
            await clickWhenClear(ed, it.x, it.y);
          }, base, { kind: 'popup-item' }));
        }
        continue;
      }
      results.push(await probe(ed, name, async () => { await clickWhenClear(ed, box.x, box.y); }, base, { kind: 'ribbon' }));
    }
  }
}

async function crawlDispatch(ed, base, ids, results, ensureContext) {
  for (const id of ids) {
    if (SKIP.has(id)) { results.push({ label: `(명령) ${id}`, skipped: true }); continue; }
    await ensureContext();
    const enabled = await ed.page.evaluate((id) => window.rhwpStudio.automation.isEnabled(id), id);
    if (!enabled) { results.push({ label: `(명령) ${id}`, disabled: true }); continue; }
    results.push(await probe(ed, `(명령) ${id}`, async () => {
      const r = await ed.page.evaluate((id) => window.rhwpStudio.automation.execute(id, {}, { allowDialog: true }), id);
      if (!r.ok) throw new Error(`실행 결과 ${JSON.stringify(r)}`);
    }, base, { kind: 'dispatch' }));
  }
}

function summarize(ctxName, results) {
  const probed = results.filter((r) => r.kind);
  // 의도된 초점 이동: 양식 모드(누름틀 밖 입력 금지), AI 도우미 열기(사이드바 입력 칸으로 초점)
  const focusByDesign = (r) => /양식 모드|form-mode|AI 도우미|toggle-panel|ai\.toggle/.test(r.label);
  const bad = probed.filter((r) => r.hang || r.errs?.length || r.threw || !r.closed || (!r.typed && !focusByDesign(r)) || (r.worst ?? 0) > 3000);
  const dead = probed.filter((r) => r.dead && r.typed);
  const lines = [`[${ctxName}] 실행 ${probed.length}, 꺼짐 ${results.filter((r) => r.disabled).length}, 건너뜀 ${results.filter((r) => r.skipped).length}, 문제 ${bad.length}, 무변화 ${dead.length}`];
  for (const r of bad) {
    lines.push(`  ✗ ${r.label}: ${[r.hang && `멈춤 ${r.hang}`, r.threw && `예외 ${r.threw}`, r.errs?.length && `콘솔 ${r.errs.join(' / ').slice(0, 300)}`, !r.closed && `닫히지 않음 ${JSON.stringify(r.left)}`, !r.typed && `닫은 뒤 타자 안 들어감(초점 ${r.ae})`, (r.worst ?? 0) > 3000 && `longtask ${r.worst}ms`].filter(Boolean).join('; ')}`);
  }
  for (const r of dead) lines.push(`  · 무변화: ${r.label}`);
  return { lines, bad, dead };
}

async function writeOut(name, results) {
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(path.join(OUT_DIR, `crawl-${name}.json`), JSON.stringify(results, null, 1));
}

// 'file' 탭은 백스테이지(파일 영역 담당)를 연다 — 크롤에서 빼고, Esc 로 닫히는지만 dialogs 시험에서 본다.
const RIBBON_TABS = ['edit', 'view', 'insert', 'format', 'page', 'review', 'tool'];

async function allIds(ed) {
  return ed.page.evaluate(() => window.rhwpStudio.automation.listCommands().map((c) => c.id));
}
async function ribbonIds(ed) {
  return ed.page.evaluate(() => [...new Set([...document.querySelectorAll('[id^="dg-rpanel-"] [data-cmd]')].map((b) => b.getAttribute('data-cmd')))]);
}

/** 기대 — 멈춤·예외·콘솔 오류·닫히지 않는 창·닫은 뒤 타자 불가가 없어야 한다. */
function verdict(ctxName, results) {
  const { lines, bad } = summarize(ctxName, results);
  console.log(lines.join('\n'));
  if (bad.length) throw new Error(`${ctxName}: 문제 ${bad.length}건\n${lines.slice(1).filter((l) => l.includes('✗')).join('\n')}`);
}

export default [
  T('전수: 빈 문서 본문 — 리본·차림표·등록 명령', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'hello world');
    const base = await sig(ed);
    const ensure = async () => {
      const s = await sig(ed);
      if (!s.focus) { await clickBody(ed, 0, 200, 110); await ed.page.keyboard.press('End'); }
    };
    const results = [];
    await crawlRibbon(ed, base, RIBBON_TABS, results, ensure);
    const seen = new Set(await ribbonIds(ed));
    const rest = (await allIds(ed)).filter((id) => !seen.has(id));
    await crawlDispatch(ed, base, rest, results, ensure);
    await writeOut('body', results);
    verdict('본문', results);
  }, { timeoutMs: 60 * 60_000 }),

  T('전수: 표 칸 안 — 표 탭·입력·서식·쪽 명령', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'before');
    await ed.page.keyboard.press('Enter');
    await insertTableGrid(ed, 3, 3);
    const tbl = (await listControls(ed, ['table']))[0];
    if (!tbl) throw new Error('준비한 표가 안 보인다');
    const cellPt = async () => pageToClient(ed, tbl.page, tbl.x + 20, tbl.y + 8);
    const ensure = async () => {
      const inCell = await inPage(ed, (ih) => { const p = ih.getCursorPosition(); return p.parentParaIndex !== undefined && p.parentParaIndex !== null && document.activeElement === ih.textarea; });
      if (!inCell) { const p = await cellPt(); await ed.page.mouse.click(p.x, p.y); await sleep(150); }
    };
    await ensure();
    await typeText(ed, 'cell');
    const base = await sig(ed);
    const results = [];
    await crawlRibbon(ed, base, ['table', 'insert', 'format', 'page', 'edit'], results, ensure);
    const ids = (await allIds(ed)).filter((id) => id.startsWith('table:'));
    const seen = new Set(await ribbonIds(ed));
    await crawlDispatch(ed, base, ids.filter((id) => !seen.has(id)), results, ensure);
    await writeOut('cell', results);
    verdict('표 칸', results);
  }, { timeoutMs: 60 * 60_000 }),

  T('전수: 도형 고른 상태 — 개체·편집·서식 명령', async ({ ed }) => {
    await newBlank(ed);
    await typeText(ed, 'shape ctx');
    // 준비: 사각형 하나(리본 → 도형 → 끌기)
    await openRibbonTab(ed, 'insert');
    const btn = await ed.page.evaluate(() => { const el = [...document.querySelectorAll('#dg-rpanel-insert [data-cmd="insert:shape"]')].find((x) => x.getBoundingClientRect().width > 0); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await ed.page.mouse.click(btn.x, btn.y);
    await ed.page.waitForSelector('.shape-picker');
    await ed.page.evaluate(() => document.querySelectorAll('.shape-picker .shape-picker-btn')[1].click());
    const a = await pageToClient(ed, 0, 150, 200); const b2 = await pageToClient(ed, 0, 300, 300);
    await ed.page.mouse.move(a.x, a.y); await ed.page.mouse.down(); await ed.page.mouse.move(b2.x, b2.y, { steps: 5 }); await ed.page.mouse.up();
    await sleep(400);
    const shp = (await listControls(ed, ['shape']))[0];
    if (!shp) throw new Error('준비한 도형이 없다');
    const ensure = async () => {
      const ok = await inPage(ed, (ih) => ih.cursor.isInPictureObjectSelection() && document.activeElement === ih.textarea);
      if (!ok) {
        const list = await listControls(ed, ['shape', 'group']);
        const s = list[0];
        if (!s) return;
        const p = await pageToClient(ed, s.page, s.x + 12, s.y + 12);
        await ed.page.mouse.click(p.x, p.y);
        await sleep(150);
      }
    };
    await ensure();
    const base = await sig(ed);
    const results = [];
    const ids = (await allIds(ed)).filter((id) => /^(insert:(arrange|caption|flip|rotate|picture|group|ungroup)|format:object-properties|edit:(copy|cut|delete|paste))/.test(id));
    await crawlDispatch(ed, base, ids, results, ensure);
    await writeOut('shape', results);
    verdict('도형 선택', results);
  }, { timeoutMs: 30 * 60_000 }),
];
