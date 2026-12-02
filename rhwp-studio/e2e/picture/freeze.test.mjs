// "멈춤" 찾기 — 쪽 수별 속성 변경·끌기 소요 시간(웹·데스크톱), 큰 그림 여러 장 문서에서 연속 끌기·속성 변경의
// 누적 시간·메모리, 실제 견본 문서에서 배치 전환 반복(조판 발산), 속성 창 극단값, 창 닫는 길마다 입력 복귀.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  PUBLIC_SAMPLES_DIR, SHOTS, act, assert, clickPicture, defineTest, dialogOk, dialogOpen, dialogSet, docWithLines,
  dragBy, editorHasFocus, inPage, insertImageViaRibbon, listPictures, markDialog, newBlank, openPropsDialogByContextMenu,
  pageCount, pageToClient, press, propsOf, selectedRef, sleep, takeLongTasks, waitFor,
} from './lib.mjs';

const first = async (ed) => (await listPictures(ed))[0];
const report = [];
async function note(name, data) {
  report.push({ name, ...data });
  console.log(`      [측정] ${name} ${JSON.stringify(data)}`);
  await fs.mkdir(SHOTS, { recursive: true });
  await fs.writeFile(path.join(SHOTS, 'freeze-measure.json'), JSON.stringify(report, null, 1));
}

/** 엔진으로 약 n 쪽짜리 글 문서를 만든다(준비). 긴 문단 하나가 약 1.4쪽 — 문단이 많으면 준비만 몇 분 걸린다. */
async function prepPages(ed, pages) {
  await newBlank(ed);
  await inPage(ed, (ih, wasm, n) => {
    const text = '가나다라마바사아자차카타파하 hello world 그림 영역 시험 문단입니다. '.repeat(70);
    ih.executeOperation({ kind: 'snapshot', operationType: 'e2ePrep', operation: (w) => {
      for (let i = 0; i < Math.max(1, Math.round(n / 1.4)); i++) {
        w.insertText(0, i, 0, text);
        w.splitParagraph(0, i, text.length);
      }
      return { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
    } });
  }, pages);
  await sleep(800);
  await ed.alive('준비 문서', 30_000);
  return pageCount(ed);
}

/** 동작 하나를 재서 { wall, worst } — 실패해도 던지지 않는다(측정용). */
async function measure(ed, fn) {
  await takeLongTasks(ed);
  const t0 = Date.now();
  await fn();
  await ed.alive('측정', 30_000);
  const wall = Date.now() - t0;
  const tasks = await takeLongTasks(ed);
  return { wall, worst: Math.round(tasks.reduce((m, t) => Math.max(m, t.dur), 0)), longSum: Math.round(tasks.reduce((s, t) => s + t.dur, 0)) };
}

async function heap(ed) {
  const m = await ed.page.metrics();
  return Math.round(m.JSHeapUsedSize / 1e6);
}

function pageScaling(desk) {
  return defineTest(`멈춤: 쪽 수(1/10/50/100)별 그림 속성 변경·끌기 소요 시간${desk ? ' — 데스크톱 다리' : ''}`, async ({ env, fx }) => {
    const rows = [];
    for (const pages of [1, 10, 50, 100]) {
      const ed = await env.open(desk ? { desk: true } : {});
      try {
        const real = await prepPages(ed, pages);
        const pic = await insertImageViaRibbon(ed, fx.jpg, { page: 0, x: 200, y: 300 });
        await clickPicture(ed, pic);
        // 끄는 동안(마우스 움직임 10번)과 놓기를 따로 잰다
        const c0 = await first(ed);
        const a = await pageToClient(ed, c0.page, c0.x + c0.w / 2, c0.y + c0.h / 2);
        await ed.page.mouse.move(a.x, a.y);
        await ed.page.mouse.down();
        const drag = await measure(ed, async () => {
          for (let i = 1; i <= 10; i++) {
            await ed.page.mouse.move(a.x + i * 3, a.y + i * 2);
            await ed.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
          }
        });
        const drop = await measure(ed, async () => { await ed.page.mouse.up(); await sleep(100); });
        const moved = await first(ed);
        assert(Math.abs(moved.x - c0.x - 30) < 3, `${pages}쪽: 놓은 뒤 그림이 30px 옮겨짐 (${moved.x - c0.x})`);
        // 화살표 키를 누르고 있으면 OS 키 반복이 쌓인다(메인 스레드가 바쁜 동안 대기열에 여러 개). CDP 로 한 번씩 보내면
        // 하나 처리될 때마다 기다려 대기열을 흉내 낼 수 없으므로, 반복 keydown 5개를 한 작업 안에서 잇달아 보낸다.
        const arrows = await measure(ed, () => inPage(ed, (ih) => {
          for (let i = 0; i < 5; i++) {
            ih.textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', repeat: i > 0, bubbles: true, cancelable: true }));
          }
        }));
        const afterArrows = await first(ed);
        assert(afterArrows.x > moved.x + 5, `${pages}쪽: 화살표로 옮겨짐`);
        await openPropsDialogByContextMenu(ed, await first(ed));
        await markDialog(ed);
        await dialogSet(ed, 'wrap-TopAndBottom', true);
        const propsChange = await measure(ed, () => dialogOk(ed));
        await openPropsDialogByContextMenu(ed, await first(ed));
        await markDialog(ed);
        await dialogSet(ed, 'treatAsChar', true);
        const tacOn = await measure(ed, () => dialogOk(ed));
        // 글 앞으로(글과 얽히지 않음) — 엔진이 앵커 문단만 다시 조합하는 좁은 길
        await openPropsDialogByContextMenu(ed, await first(ed));
        await markDialog(ed);
        await dialogSet(ed, 'treatAsChar', false);
        await dialogSet(ed, 'wrap-InFrontOfText', true);
        await dialogOk(ed);
        const f0 = await first(ed);
        await clickPicture(ed, f0);
        const fa = await pageToClient(ed, f0.page, f0.x + f0.w / 2, f0.y + f0.h / 2);
        await ed.page.mouse.move(fa.x, fa.y);
        await ed.page.mouse.down();
        for (let i = 1; i <= 6; i++) await ed.page.mouse.move(fa.x + i * 4, fa.y + i * 3);
        const dropFront = await measure(ed, async () => { await ed.page.mouse.up(); await sleep(100); });
        const errs = ed.takeConsoleErrors();
        rows.push({ pages: real, drag, drop, arrows, propsChange, tacOn, dropFront, errs: errs.length });
        await note(`쪽 수 ${pages}${desk ? ' 데스크톱' : ''}`, { realPages: real, drag, drop, dropFront, arrows, propsChange, tacOn, consoleErrors: errs.slice(0, 2) });
      } finally {
        await ed.close();
      }
    }
    // 기준: 끄는 동안 한 프레임이 0.3초, 놓기·속성 확인 한 번이 2초를 넘으면 "거의 멈춤"
    for (const r of rows) {
      assert(r.drag.worst <= 300, `${r.pages}쪽 끄는 동안 longtask ${r.drag.worst}ms ≤ 300`);
      // 잇단 화살표 5번은 한두 번의 적용으로 묶여야 한다(키 반복이 쌓여 몇 초씩 멈추지 않게)
      assert(r.arrows.longSum <= Math.max(1500, r.drop.longSum * 2.5), `${r.pages}쪽 화살표 5번 누적 ${r.arrows.longSum}ms ≤ 놓기 ${r.drop.longSum}ms×2.5`);
      assert(r.drop.worst <= 2000, `${r.pages}쪽 놓기 longtask ${r.drop.worst}ms ≤ 2000`);
      assert(r.propsChange.worst <= 2000, `${r.pages}쪽 속성 확인 longtask ${r.propsChange.worst}ms ≤ 2000`);
      assert(r.tacOn.worst <= 2000, `${r.pages}쪽 글자처럼 켜기 longtask ${r.tacOn.worst}ms ≤ 2000`);
    }
  }, { timeoutMs: 900_000, open: desk ? { desk: true } : {} });
}

/** 문단마다 첫 글자 캐럿 자리(쪽·x·y)와 그림 배치·쪽 수 — 조판 결과 지문. */
async function layoutFingerprint(ed) {
  return inPage(ed, (ih, wasm) => {
    const paras = [];
    const n = wasm.getParagraphCount ? wasm.getParagraphCount(0) : null;
    const count = typeof n === 'number' ? n : 400;
    for (let p = 0; p < count; p++) {
      try {
        const r = wasm.getCursorRect(0, p, 0);
        paras.push([r.pageIndex, Math.round(r.x), Math.round(r.y)]);
        const len = wasm.getParagraphLength?.(0, p);
        if (typeof len === 'number' && len > 40) {
          const r2 = wasm.getCursorRect(0, p, 40);
          paras.push([r2.pageIndex, Math.round(r2.x), Math.round(r2.y)]);
        }
      } catch { break; }
    }
    const pics = [];
    for (let pg = 0; pg < wasm.pageCount; pg++) for (const c of wasm.getPageControlLayout(pg).controls) if (c.type === 'image') pics.push([pg, Math.round(c.x), Math.round(c.y), Math.round(c.w), Math.round(c.h)]);
    return { pages: wasm.pageCount, paras, pics };
  });
}

const narrowEquivalence = (wrap) => defineTest(`조판 동일성: ${wrap} 그림을 여러 번 옮기고 크기 바꾼 결과가 저장 뒤 다시 연 문서(전체 조판)와 같다`, async ({ ed, fx }) => {
  const real = await prepPages(ed, 20);
  const pic = await insertImageViaRibbon(ed, fx.jpg, { page: 0, x: 200, y: 300 });
  await clickPicture(ed, pic);
  await openPropsDialogByContextMenu(ed, await first(ed));
  await markDialog(ed);
  await dialogSet(ed, `wrap-${wrap}`, true);
  await act(ed, '확인', () => dialogOk(ed), { budget: 3000 });
  for (let i = 0; i < 4; i++) {
    const c = await first(ed);
    await act(ed, `끌기 ${i}`, () => dragBy(ed, { page: c.page, x: c.x + c.w / 2, y: c.y + c.h / 2 }, 25, 30 + i * 10, 6), { budget: 3000 });
  }
  await act(ed, '화살표', () => press(ed, 'ArrowDown'), { budget: 3000 });
  const live = await layoutFingerprint(ed);
  const file = path.join(SHOTS, `equiv-${wrap}-${Date.now()}.hwp`);
  const { exportTo } = await import('./lib.mjs');
  await exportTo(ed, file, 'hwp');
  await ed.openDocument(file);
  await waitFor(async () => (await listPictures(ed)).length === 1, 15000, '다시 연 문서의 그림');
  const reloaded = await layoutFingerprint(ed);
  await note(`조판 동일성 ${wrap}`, { realPages: real, livePages: live.pages, reloadedPages: reloaded.pages, paras: live.paras.length, pics: [live.pics, reloaded.pics] });
  assert(live.pages === reloaded.pages, `쪽 수 같음 (${live.pages} vs ${reloaded.pages})`);
  assert(JSON.stringify(live.pics) === JSON.stringify(reloaded.pics), `그림 배치 같음 (${JSON.stringify(live.pics)} vs ${JSON.stringify(reloaded.pics)})`);
  const diff = live.paras.findIndex((v, i) => JSON.stringify(v) !== JSON.stringify(reloaded.paras[i]));
  assert(diff < 0 && live.paras.length === reloaded.paras.length, `줄 배치 같음 (첫 차이 ${diff}: ${JSON.stringify(live.paras[diff])} vs ${JSON.stringify(reloaded.paras[diff])})`);
}, { timeoutMs: 400_000 });

export default [
  narrowEquivalence('InFrontOfText'),
  narrowEquivalence('BehindText'),
  narrowEquivalence('Square'),
  pageScaling(false),
  pageScaling(true),

  defineTest('멈춤: 큰 jpg 세 장 문서에서 끌기 30번·속성 변경 30번 — 누적 시간·메모리·자동 저장', async ({ ed, fx }) => {
    await docWithLines(ed, 30);
    for (const [x, y] of [[120, 200], [140, 500], [160, 800]]) {
      await act(ed, '큰 그림 넣기', () => insertImageViaRibbon(ed, fx.hugeJpg, { page: 0, x, y }), { budget: 3000, wallBudget: 30000 });
    }
    // 자동 저장·스냅샷이 얼마나 도는지 센다
    await inPage(ed, () => {
      window.__e2eCount = { exportHwp: 0, saveSnapshot: 0, autosave: 0 };
      const w = window.__docHub?.focused?.wasm ?? window.__wasm;
      for (const k of ['exportHwp', 'saveSnapshot']) {
        const orig = w[k].bind(w);
        w[k] = (...a) => { window.__e2eCount[k]++; return orig(...a); };
      }
      const am = window.__docHub?.focused?.autosaveManager ?? window.__autosaveManager;
      for (const k of Object.getOwnPropertyNames(Object.getPrototypeOf(am))) {
        if (!/save|flush|persist|write/i.test(k) || typeof am[k] !== 'function') continue;
        const orig = am[k].bind(am);
        am[k] = (...a) => { window.__e2eCount.autosave++; return orig(...a); };
      }
    });
    const pics = await listPictures(ed);
    const target = pics[0];
    await clickPicture(ed, target);
    const heap0 = await heap(ed);
    let dragWall = 0, dragWorst = 0;
    for (let i = 0; i < 30; i++) {
      const c = (await listPictures(ed)).find((p) => p.ppi === target.ppi && p.ci === target.ci) ?? (await first(ed));
      const m = await measure(ed, () => dragBy(ed, { page: c.page, x: c.x + c.w / 2, y: c.y + c.h / 2 }, i % 2 ? -12 : 12, 4, 6));
      dragWall += m.wall; dragWorst = Math.max(dragWorst, m.worst);
    }
    const afterDrags = await inPage(ed, () => ({ ...window.__e2eCount }));
    const heap1 = await heap(ed);
    let propsWall = 0, propsWorst = 0;
    const wraps = ['InFrontOfText', 'Square', 'BehindText', 'TopAndBottom', 'Square'];
    for (let i = 0; i < 30; i++) {
      await openPropsDialogByContextMenu(ed, (await listPictures(ed)).find((p) => p.ppi === target.ppi && p.ci === target.ci) ?? (await first(ed)));
      await markDialog(ed);
      await dialogSet(ed, `wrap-${wraps[i % wraps.length]}`, true);
      const m = await measure(ed, () => dialogOk(ed));
      propsWall += m.wall; propsWorst = Math.max(propsWorst, m.worst);
    }
    const afterProps = await inPage(ed, () => ({ ...window.__e2eCount }));
    const heap2 = await heap(ed);
    // 되돌리기 60번
    const undo = await measure(ed, async () => { for (let i = 0; i < 60; i++) await press(ed, 'Control', 'z'); });
    const heap3 = await heap(ed);
    const errs = ed.takeConsoleErrors();
    await note('큰 그림 3장 연속', { dragWall, dragWorst, afterDrags, propsWall, propsWorst, afterProps, undo, heapMB: [heap0, heap1, heap2, heap3], consoleErrors: errs.slice(0, 3) });
    assert(errs.length === 0, `콘솔 오류 없음: ${errs.slice(0, 2).join(' | ')}`);
    assert(dragWorst <= 1000, `끌기 longtask ${dragWorst}ms ≤ 1000`);
    assert(propsWorst <= 2000, `속성 확인 longtask ${propsWorst}ms ≤ 2000`);
    assert(afterDrags.saveSnapshot === 0, `끌기 중 스냅샷 없음 (${afterDrags.saveSnapshot})`);
  }, { timeoutMs: 900_000 }),

  defineTest('멈춤: biz_plan.hwp 에 그림을 넣고 글자처럼↔어울림↔자리 차지를 여러 번 오가도 쪽 수가 발산하지 않는다', async ({ ed, fx }) => {
    await ed.openDocument(path.join(PUBLIC_SAMPLES_DIR, 'biz_plan.hwp'));
    const pages0 = await pageCount(ed);
    const pic = await act(ed, '그림 넣기', () => insertImageViaRibbon(ed, fx.jpg, { page: 0, x: 300, y: 400 }), { wallBudget: 20000 });
    await clickPicture(ed, pic);
    const seq = [['treatAsChar', true], ['treatAsChar', false], ['wrap-TopAndBottom', true], ['treatAsChar', true], ['treatAsChar', false], ['wrap-Square', true], ['wrap-TopAndBottom', true], ['treatAsChar', true]];
    const counts = [];
    for (const [k, v] of seq) {
      await act(ed, `속성 창 ${k}`, async () => openPropsDialogByContextMenu(ed, await first(ed)), { budget: 2000 });
      await markDialog(ed);
      await dialogSet(ed, k, v);
      await act(ed, `확인 ${k}=${v}`, () => dialogOk(ed), { budget: 2000, wallBudget: 10000 });
      counts.push(await pageCount(ed));
      const c = await first(ed);
      await act(ed, `누르기 ${k}`, () => clickPicture(ed, c), { budget: 1500 });
    }
    await note('biz_plan 배치 전환', { pages0, counts });
    assert(Math.max(...counts) <= pages0 + 2, `쪽 수가 발산하지 않음 (${pages0} → ${counts.join(',')})`);
    for (let i = 0; i < seq.length + 1; i++) await act(ed, `되돌리기 ${i}`, () => press(ed, 'Control', 'z'), { budget: 2000 });
    assert(await pageCount(ed) === pages0, `되돌리기로 처음 쪽 수 (${await pageCount(ed)} vs ${pages0})`);
  }, { timeoutMs: 400_000 }),

  defineTest('멈춤: 표가 많은 견본의 표 칸을 눌러 넣은 그림도 배치 전환·끌기가 된다', async ({ ed, fx }) => {
    await ed.openDocument(path.join(PUBLIC_SAMPLES_DIR, 'biz_plan.hwp'));
    const cell = await inPage(ed, (ih, wasm) => {
      for (let p = 0; p < wasm.pageCount; p++) for (const c of wasm.getPageControlLayout(p).controls) if (c.type === 'table') return { ...c, page: p };
      return null;
    });
    assert(cell, '표 있음');
    const pic = await act(ed, '표 칸에 넣기', () => insertImageViaRibbon(ed, fx.png, { page: cell.page, x: cell.x + 15, y: cell.y + 6 }), { wallBudget: 20000 });
    await clickPicture(ed, pic);
    for (const [k, v] of [['treatAsChar', true], ['treatAsChar', false], ['wrap-InFrontOfText', true]]) {
      await act(ed, `속성 창 ${k}`, async () => openPropsDialogByContextMenu(ed, await first(ed)), { budget: 2000 });
      await markDialog(ed);
      await dialogSet(ed, k, v);
      await act(ed, `확인 ${k}`, () => dialogOk(ed), { budget: 2000 });
    }
    const c = await first(ed);
    await act(ed, '끌기', () => dragBy(ed, { page: c.page, x: c.x + c.w / 2, y: c.y + c.h / 2 }, 20, 10), { budget: 1000 });
  }, { timeoutMs: 300_000 }),

  defineTest('멈춤: 속성 창 극단값(0·음수·아주 큼·쪽 밖·회전 뒤 자르기)에도 멈추거나 예외가 나지 않는다', async ({ ed, fx }) => {
    await docWithLines(ed, 6);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await clickPicture(ed, pic);
    const cases = [
      { width: 0 }, { height: -10 }, { width: 99999 }, { height: 99999 },
      { horzOffset: -500 }, { vertOffset: 99999 }, { horzOffset: 99999, vertOffset: -99999 },
      { rotation: 400 }, { rotation: -720 }, { rotation: 45 },
    ];
    for (const c of cases) {
      const label = JSON.stringify(c);
      await act(ed, `열기 ${label}`, async () => openPropsDialogByContextMenu(ed, (await first(ed)) ?? pic), { budget: 2000 });
      await markDialog(ed);
      for (const [k, v] of Object.entries(c)) await dialogSet(ed, k, v);
      await act(ed, `확인 ${label}`, () => dialogOk(ed), { budget: 2000, allowConsole: [/개체 속성|InputHandler/] });
      if (await dialogOpen(ed)) await press(ed, 'Escape');
      const pics = await listPictures(ed);
      assert(pics.length === 1, `그림이 남아 있음 ${label}`);
      const p = await propsOf(ed, pics[0]);
      assert(p.width > 0 && p.height > 0, `크기가 양수 ${label} (${p.width}x${p.height})`);
      // 상한은 한컴 값을 확인하지 못해 단정하지 않는다(기록만) — 여기서는 멈춤·예외가 없는지가 기준이다.
      await note(`극단값 ${label}`, { width: p.width, height: p.height, horzOffset: p.horzOffset, vertOffset: p.vertOffset, rotation: p.rotationAngle, pages: await pageCount(ed) });
      // 다음 경우를 같은 출발점에서 — 되돌리기로 원래 그림으로 돌린 뒤 다시 고른다
      await act(ed, `되돌리기 ${label}`, async () => { await press(ed, 'Escape'); await press(ed, 'Control', 'z'); }, { budget: 2000 });
      const back = await propsOf(ed, (await listPictures(ed))[0]);
      assert(back.width === 18000 && back.horzOffset === 14977, `되돌리기로 원래 크기·위치 ${label} (${back.width}, ${back.horzOffset})`);
      await act(ed, `누르기 ${label}`, async () => clickPicture(ed, (await listPictures(ed))[0]), { budget: 1500 });
    }
    // 회전 뒤 자르기(그림 탭)
    await act(ed, '열기 자르기', async () => openPropsDialogByContextMenu(ed, await first(ed)), { budget: 2000 });
    await markDialog(ed);
    await ed.page.evaluate(() => [...document.querySelectorAll('.pp-dialog .dialog-tab')].find((t) => t.textContent === '그림')?.click());
    const cropOk = await ed.page.evaluate(() => {
      const inputs = [...document.querySelectorAll('.pp-dialog .dialog-tab-panel[data-tab="picture"] input.dialog-input')];
      return inputs.length;
    });
    void cropOk;
    await act(ed, '확인 자르기', () => dialogOk(ed), { budget: 2000 });
    assert((await listPictures(ed)).length === 1, '그림이 남아 있음');
  }),

  defineTest('입력 복귀: 속성 창을 확인·취소·×·Esc·바깥 누르기로 닫은 뒤 키와 마우스가 모두 먹는다', async ({ ed, fx }) => {
    await docWithLines(ed, 6);
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await clickPicture(ed, pic);
    const ways = {
      확인: () => ed.page.click('.pp-dialog .dialog-btn-primary'),
      취소: () => ed.page.click('.pp-dialog .cs-right-col .dialog-btn:not(.dialog-btn-primary)'),
      '×': () => ed.page.click('.pp-dialog .dialog-close'),
      Esc: () => press(ed, 'Escape'),
      바깥: async () => { await ed.page.mouse.click(5, 990); await sleep(150); },
    };
    for (const [way, close] of Object.entries(ways)) {
      await act(ed, `열기 (${way})`, async () => openPropsDialogByContextMenu(ed, await first(ed)));
      await act(ed, `닫기 ${way}`, async () => { await close(); await sleep(200); });
      const open = await dialogOpen(ed);
      if (open) {
        // 한컴의 개체 속성 창은 모달 — 바깥을 눌러도 닫히지 않는다. 그 경우 Esc 로 닫고 계속한다.
        assert(way === '바깥', `${way} 로 닫힘`);
        await press(ed, 'Escape');
        continue;
      }
      assert(await editorHasFocus(ed), `${way} 뒤 키보드 초점이 편집기`);
      const before = await first(ed);
      await act(ed, `화살표 (${way})`, () => press(ed, 'ArrowRight'));
      const after = await first(ed);
      assert(after.x > before.x, `${way} 뒤 화살표로 옮겨짐`);
      await act(ed, `Esc 선택 해제 (${way})`, () => press(ed, 'Escape'));
      await act(ed, `다시 누르기 (${way})`, () => clickPicture(ed, after));
      assert((await selectedRef(ed))?.type === 'image', `${way} 뒤 마우스로 다시 고름`);
      // 글자 입력도 먹는가
      await press(ed, 'Escape');
      const body = await pageToClient(ed, 0, 150, 120);
      await ed.page.mouse.click(body.x, body.y);
      const len0 = await inPage(ed, (ih, wasm) => wasm.getParagraphLength?.(0, ih.cursor.getPosition().paragraphIndex) ?? null);
      await ed.page.keyboard.type('z');
      const len1 = await inPage(ed, (ih, wasm) => wasm.getParagraphLength?.(0, ih.cursor.getPosition().paragraphIndex) ?? null);
      if (len0 !== null) assert(len1 === len0 + 1, `${way} 뒤 글자 입력 (${len0} → ${len1})`);
      await clickPicture(ed, await first(ed));
    }
    await waitFor(async () => true, 10, '');
  }),
];
