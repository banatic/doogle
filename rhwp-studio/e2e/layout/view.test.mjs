// 보기·창 — 유리 리본(문서가 리본·상태 표시줄 뒤까지 깔린다)에서 화면 좌표 계산이 "보이는 띠" 기준인지.
//
// 결함 유형 1(가려진 영역 계산 오류)을 이 영역에서 찾는다: 스크롤 영역의 clientHeight 는 유리 리본이 "보이는 높이"로
// 줄여 내놓는데, 요소 상자(getBoundingClientRect) 기준 좌표와 섞어 쓰면 리본 높이(약 200px)만큼 어긋난다.
import {
  T, Checks, inPage, newBlank, sleep, visibleBand, pageToClientNoScroll, scrollPagePointTo, press, typeText,
  act, editorHasFocus, cursorPos, clickBody, waitFor, realErrors,
} from './lib.mjs';

const realErrorsOf = (ed) => realErrors(ed.takeConsoleErrors());

/** 화면 clientY 아래의 문서 점(쪽 번호, 쪽 안 y) */
async function docPointAt(ed, clientX, clientY) {
  return inPage(ed, (ih, wasm, a) => {
    const sc = ih.container.querySelector('#scroll-content');
    const r = sc.getBoundingClientRect();
    const zoom = ih.viewportManager.getZoom();
    const cy = a.y - r.top;
    const cx = a.x - r.left;
    const pi = ih.virtualScroll.getPageAtPoint(cx, cy);
    return { page: pi, y: (cy - ih.virtualScroll.getPageOffset(pi)) / zoom, x: (cx - ih.virtualScroll.getPageLeftResolved(pi, sc.clientWidth)) / zoom, zoom };
  }, { x: clientX, y: clientY });
}

async function glassOn(ed) { return ed.page.evaluate(() => document.documentElement.hasAttribute('data-dg-glass')); }

/** 여러 쪽짜리 문서 — 줄을 많이 넣는다. */
async function manyLines(ed, n) {
  for (let i = 0; i < n; i++) {
    await ed.page.keyboard.sendCharacter(`Line ${i} the quick brown fox jumps over the lazy dog`);
    await ed.page.keyboard.press('Enter');
  }
  await sleep(300);
}

/** 문단 para 의 charOffset 자리 캐럿 사각형(쪽 좌표) */
async function caretRectAt(ed, para, off) {
  return inPage(ed, (ih, wasm, a) => JSON.parse(JSON.stringify(wasm.getCursorRect(0, a.para, a.off))), { para, off });
}

/** 보이는 띠의 위쪽·가운데·아래쪽 줄을 눌러 캐럿이 그 글자 자리에 가는지 본다. */
async function clickAccuracy(ed, c, label) {
  const band = await visibleBand(ed);
  for (const frac of [0.04, 0.5, 0.96]) {
    const targetY = band.top + (band.bottom - band.top) * frac;
    // 그 높이에 있는 문단을 찾는다
    const hit = await inPage(ed, (ih, wasm, a) => {
      const sc = ih.container.querySelector('#scroll-content');
      const r = sc.getBoundingClientRect();
      const zoom = ih.viewportManager.getZoom();
      const n = wasm.getParagraphCount(0);
      for (let p = 0; p < n; p++) {
        const cr = wasm.getCursorRect(0, p, 3);
        const y = r.top + ih.virtualScroll.getPageOffset(cr.pageIndex) + (cr.y + cr.height / 2) * zoom;
        const x = r.left + ih.virtualScroll.getPageLeftResolved(cr.pageIndex, sc.clientWidth) + cr.x * zoom;
        if (Math.abs(y - a.y) < cr.height * zoom * 0.6) return { p, x, y };
      }
      return null;
    }, { y: targetY });
    if (!hit) continue;
    const el = await ed.page.evaluate((x, y) => { const e = document.elementFromPoint(x, y); return e ? `${e.tagName}#${e.id}.${e.className}` : ''; }, hit.x + 1, hit.y);
    await ed.page.mouse.click(hit.x + 1, hit.y);
    await sleep(150);
    const pos = await cursorPos(ed);
    c.ok(pos.paragraphIndex === hit.p && Math.abs(pos.charOffset - 3) <= 1,
      `${label}: 띠 ${Math.round(frac * 100)}% 높이(문단 ${hit.p}, 3번째 글자)를 눌렀는데 캐럿이 문단 ${pos.paragraphIndex}/${pos.charOffset} (그 자리 요소 ${el})`);
  }
}

export default [
  T('보기: 창 크기 바꾼 뒤(좁은·아주 작은·큰 창) 누른 자리에 캐럿이 간다', async ({ ed }) => {
    await newBlank(ed);
    await manyLines(ed, 60);
    const c = new Checks();
    const sizes = [[1600, 1000], [1000, 760], [760, 600], [520, 420], [1920, 1200]];
    for (const [w, h] of sizes) {
      await ed.page.setViewport({ width: w, height: h });
      await sleep(900);
      await ed.alive(`창 ${w}×${h}`);
      const band = await visibleBand(ed);
      c.ok(band.bottom - band.top > 60, `창 ${w}×${h}: 보이는 문서 띠가 너무 작다 ${JSON.stringify(band)}`);
      await scrollPagePointTo(ed, 1, 100, band.top + 20);
      await clickAccuracy(ed, c, `창 ${w}×${h}`);
      // 캐럿을 띠 맨 아래 줄로 옮긴 뒤 아래 화살표 → 캐럿이 상태 표시줄 밑으로 숨지 않고 따라 스크롤
      for (let i = 0; i < 4; i++) await press(ed, 'ArrowDown');
      const vis = await inPage(ed, (ih) => {
        const r = ih.cursor.getRect();
        const sc = ih.container.querySelector('#scroll-content').getBoundingClientRect();
        const zoom = ih.viewportManager.getZoom();
        const y = sc.top + ih.virtualScroll.getPageOffset(r.pageIndex) + r.y * zoom;
        const cs = getComputedStyle(ih.container);
        const cr = ih.container.getBoundingClientRect();
        return { top: y, bottom: y + r.height * zoom, bandTop: cr.top + parseFloat(cs.paddingTop), bandBottom: cr.bottom - parseFloat(cs.paddingBottom) };
      });
      c.ok(vis.top >= vis.bandTop - 1 && vis.bottom <= vis.bandBottom + 1, `창 ${w}×${h}: 아래 화살표 뒤 캐럿이 보이는 띠 밖(리본·상태 표시줄 밑) ${JSON.stringify(vis)}`);
      for (let i = 0; i < 30; i++) await press(ed, 'ArrowUp');
      const vis2 = await inPage(ed, (ih) => {
        const r = ih.cursor.getRect();
        const sc = ih.container.querySelector('#scroll-content').getBoundingClientRect();
        const zoom = ih.viewportManager.getZoom();
        const y = sc.top + ih.virtualScroll.getPageOffset(r.pageIndex) + r.y * zoom;
        const cs = getComputedStyle(ih.container);
        const cr = ih.container.getBoundingClientRect();
        return { top: y, bottom: y + r.height * zoom, bandTop: cr.top + parseFloat(cs.paddingTop), bandBottom: cr.bottom - parseFloat(cs.paddingBottom) };
      });
      c.ok(vis2.top >= vis2.bandTop - 1 && vis2.bottom <= vis2.bandBottom + 1, `창 ${w}×${h}: 위 화살표 뒤 캐럿이 리본 밑으로 숨었다 ${JSON.stringify(vis2)}`);
      c.eq(realErrorsOf(ed), [], `창 ${w}×${h} 콘솔 오류`);
    }
    await ed.page.setViewport({ width: 1600, height: 1000 });
    c.done();
  }),

  T('보기: 확대·축소 단추·맞춤 뒤 누른 자리에 캐럿이 간다', async ({ ed }) => {
    await newBlank(ed);
    await manyLines(ed, 60);
    const c = new Checks();
    for (const id of ['view:zoom-fit-width', 'view:zoom-fit-page', 'view:zoom-in', 'view:zoom-in', 'view:zoom-out', 'view:zoom-200', 'view:zoom-50', 'view:zoom-100']) {
      await act(ed, id, async () => {
        await ed.page.evaluate((id) => window.rhwpStudio.automation.execute(id), id);
        await sleep(700);
      });
      const band = await visibleBand(ed);
      await scrollPagePointTo(ed, 0, 120, band.top + 30);
      await clickAccuracy(ed, c, id);
    }
    c.done();
  }),

  T('보기: 어두운/밝은 테마·간소화 리본·리본 접기 뒤 누른 자리에 캐럿이 간다', async ({ ed }) => {
    await newBlank(ed);
    await manyLines(ed, 40);
    const c = new Checks();
    for (const step of ['view:theme-dark', 'view:theme-light', 'ribbon-simple', 'ribbon-simple', 'ribbon-collapse', 'ribbon-collapse']) {
      if (step.startsWith('view:')) await ed.page.evaluate((id) => window.rhwpStudio.automation.execute(id), step);
      else {
        // 리본 보기 탭의 셸 단추
        const label = step === 'ribbon-simple' ? '간소화 리본' : null;
        if (label) {
          const b = await ed.page.evaluate((l) => { const el = [...document.querySelectorAll('#dg-rpanel-view button')].find((x) => (x.getAttribute('aria-label') ?? x.textContent).includes(l)); if (!el) return null; const r = el.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; }, label);
          if (b) await ed.page.mouse.click(b.x, b.y); else await ed.page.keyboard.down('Control');
          if (!b) { await ed.page.keyboard.up('Control'); }
        } else {
          await press(ed, 'Control', 'F1');
        }
      }
      await sleep(700);
      await ed.alive(step);
      const band = await visibleBand(ed);
      await scrollPagePointTo(ed, 0, 120, band.top + 30);
      await clickAccuracy(ed, c, step);
    }
    c.done();
  }),

  T('보기: Ctrl+휠 확대는 마우스 아래 문서 점을 그 자리에 둔다(유리 리본)', async ({ ed }) => {
    await newBlank(ed);
    await manyLines(ed, 60);
    const c = new Checks();
    c.ok(await glassOn(ed), '유리 리본이 기본으로 켜져 있어야 한다(이 시험의 전제)');
    const band = await visibleBand(ed);
    // 보이는 띠의 위쪽 1/5 지점 — 리본 바로 아래 영역
    for (const frac of [0.15, 0.5, 0.85]) {
      await inPage(ed, () => window.rhwpStudio.automation.execute('view:zoom-100'));
      await sleep(400);
      await scrollPagePointTo(ed, 0, 300, band.top + (band.bottom - band.top) * 0.5);
      const x = (band.left + band.right) / 2 - 100;
      const y = band.top + (band.bottom - band.top) * frac;
      const before = await docPointAt(ed, x, y);
      await ed.page.mouse.move(x, y);
      await ed.page.keyboard.down('Control');
      for (let i = 0; i < 3; i++) { await ed.page.mouse.wheel({ deltaY: -100 }); await sleep(60); }
      await ed.page.keyboard.up('Control');
      // 부드러운 확대가 가라앉을 때까지
      await sleep(1500);
      await ed.alive('Ctrl+휠');
      const after = await docPointAt(ed, x, y);
      c.ok(after.zoom > before.zoom + 0.05, `확대되어야 한다: ${before.zoom} → ${after.zoom}`);
      const dy = Math.abs((after.y - before.y) * after.zoom);
      c.ok(after.page === before.page && dy < 12,
        `띠 ${Math.round(frac * 100)}% 지점: 마우스 아래 문서 점이 화면에서 ${Math.round(dy)}px 움직였다 (쪽 ${before.page}/${before.y.toFixed(1)} → ${after.page}/${after.y.toFixed(1)}, 배율 ${after.zoom.toFixed(2)})`);
    }
    c.done();
  }),

  T('보기: 글 끌어 고르기 — 보이는 띠 안쪽에서는 저절로 스크롤되지 않고, 리본 바로 밑에서는 위로 스크롤된다', async ({ ed }) => {
    await newBlank(ed);
    await manyLines(ed, 80);
    const c = new Checks();
    const band = await visibleBand(ed);
    const mid = (band.top + band.bottom) / 2;
    // 둘째 쪽 위쪽을 띠 가운데로
    await scrollPagePointTo(ed, 1, 200, mid);
    const sc0 = await inPage(ed, (ih) => ih.container.scrollTop);
    const start = await pageToClientNoScroll(ed, 1, 120, 200);
    const m = ed.page.mouse;
    await m.move(start.x, start.y);
    await m.down();
    // 아래로: 보이는 띠 아래 끝에서 120px 위(가장자리 밖이 아님) 에서 멈춰 잠깐 기다린다
    const holdY = band.bottom - 120;
    for (let i = 1; i <= 8; i++) await m.move(start.x + 40, start.y + ((holdY - start.y) * i) / 8);
    await sleep(700);
    const sc1 = await inPage(ed, (ih) => ih.container.scrollTop);
    c.ok(Math.abs(sc1 - sc0) < 2, `띠 아래 끝에서 120px 위에 멈춘 끌기에서 문서가 저절로 ${Math.round(sc1 - sc0)}px 스크롤됐다(가장자리 기준이 리본 높이만큼 위로 어긋남)`);
    // 위로: 리본 바로 밑(보이는 띠 위 끝 + 8px)
    await m.move(start.x + 40, band.top + 8, { steps: 6 });
    await sleep(700);
    const sc2 = await inPage(ed, (ih) => ih.container.scrollTop);
    c.ok(sc2 < sc1 - 20, `리본 바로 밑으로 끌면 위로 스크롤되어야 한다: ${Math.round(sc1)} → ${Math.round(sc2)}`);
    await m.up();
    await ed.alive('끌기 끝');
    c.done();
  }),
];
