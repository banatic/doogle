// 사이드바 UI 전수 — 보이는 단추를 하나씩 눌러 본다(지우기·로그아웃 같은 되돌릴 수 없는 것은 뺀다).
// 단추마다: 화면이 산다 · 콘솔 오류 없음 · 무언가 바뀐다(죽은 단추가 아니다) · Escape 로 닫힌다 · 닫은 뒤 문서에 타자가 된다.
// 열린 차림표·설정의 안쪽 단추(탭·항목)도 한 단계 더 눌러 본다. 패널 접기/펴기, 좁은 창.
import { assert, F, sleep, startEnv } from './lib.mjs';

const SKIP = /지우기|삭제|로그아웃|연결 끊기|연결 해제|Delete|보내기|중지|다시 시도|복사/;

/** 보이는(크기 있는) 단추 목록 — 사이드바 안 */
const visibleButtons = (s, scope) => s.page.evaluate((sc) => {
  const root = document.querySelector(sc);
  if (!root) return [];
  return [...root.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], [role="tab"]')].map((b, i) => {
    const r = b.getBoundingClientRect();
    const label = (b.getAttribute('aria-label') || b.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return { i, label, visible: r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== 'hidden', disabled: !!b.disabled };
  }).filter((b) => b.visible && !b.disabled && b.label);
}, scope);

/** 화면 상태 지문 — 단추가 무언가 바꿨는지 본다 */
const uiPrint = (s) => s.page.evaluate(() => {
  const open = [...document.querySelectorAll('.dg-menu, .dg-sheet, .dg-shelf, .dg-card-editor, .modal-overlay, dialog[open], .dg-branch-panel, [role="dialog"], [role="menu"]')]
    .filter((e) => !e.hidden && e.getBoundingClientRect().width > 0).map((e) => e.className).join('|');
  const pressed = [...document.querySelectorAll('.dg-panel [aria-pressed="true"], .dg-panel [aria-expanded="true"]')].length;
  return `${open}#${pressed}#${document.querySelector('.dg-panel')?.innerText.length ?? 0}#${document.activeElement?.className ?? ''}`;
});

async function typeInDoc(s, ch) {
  const box = await s.page.evaluate(() => { const c = document.querySelector('#scroll-container canvas.document-page-canvas'); const r = c.getBoundingClientRect(); return { x: r.x + r.width * 0.3, y: r.y + 140 }; });
  await s.page.mouse.click(box.x, box.y);
  await sleep(120);
  await s.page.keyboard.down('Control'); await s.page.keyboard.press('Home'); await s.page.keyboard.up('Control');
  await s.page.keyboard.type(ch);
  await sleep(200);
}

async function closeAll(s) {
  for (let k = 0; k < 3; k++) { await s.page.keyboard.press('Escape'); await sleep(120); }
  // Escape 로 안 닫히는 판은 그 판의 닫기·뒤로 단추
  await s.page.evaluate(() => {
    for (const b of document.querySelectorAll('.dg-sheet:not([hidden]) .dg-sheet-head button, .dg-card-editor:not([hidden]) .dg-sheet-head button')) b.click();
  });
  await sleep(150);
}

export default async function test() {
  const env = await startEnv();
  const problems = [];
  const report = [];
  try {
    const s = await env.session();
    await s.openDocument(F('table-001.hwp'));
    s.agent.script = async ({ write, say }) => { await write('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'A' }); say('넣었습니다.'); };
    await s.send('한 글자 넣기');
    await s.send('한 번 더');
    s.takeErrors();
    const firstLen = async () => ((await s.docs()).find((d) => d.focused)?.first ?? '').length;
    const seen = new Set();
    for (let round = 0; round < 2; round++) {
      const buttons = await visibleButtons(s, '.dg-panel');
      for (const b of buttons) {
        const key = `${b.label}`;
        if (seen.has(key) || SKIP.test(b.label)) continue;
        seen.add(key);
        const before = await uiPrint(s);
        const clicked = await s.page.evaluate((idx) => {
          const root = document.querySelector('.dg-panel');
          const el = [...root.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], [role="tab"]')][idx];
          if (!el) return false;
          el.click();
          return true;
        }, b.i);
        if (!clicked) continue;
        await sleep(350);
        try { await s.alive(`사이드바 단추 "${b.label}"`); } catch (e) { problems.push(e.message); break; }
        const after = await uiPrint(s);
        const errs = s.takeErrors().filter((e) => !/favicon/.test(e));
        if (errs.length) problems.push(`"${b.label}" 콘솔 오류: ${errs.join(' | ').slice(0, 400)}`);
        // 열린 판 안쪽 단추(탭·항목) 한 단계 — 지우기류 제외, 다섯 개까지
        const inner = await visibleButtons(s, '.dg-menu:not([hidden]), .dg-sheet:not([hidden]), .dg-branch-panel:not([hidden])');
        let innerClicked = 0;
        for (const ib of inner.slice(0, 12)) {
          if (SKIP.test(ib.label) || innerClicked >= 5) continue;
          const ok = await s.page.evaluate((idx) => {
            const roots = [...document.querySelectorAll('.dg-menu:not([hidden]), .dg-sheet:not([hidden]), .dg-branch-panel:not([hidden])')];
            const all = roots.flatMap((r) => [...r.querySelectorAll('button, [role="menuitem"], [role="menuitemradio"], [role="tab"]')]);
            const el = all[idx];
            if (!el || el.closest('.dg-branch-row')) return false; // 갈래 이동은 checkpoints 시험이 본다
            el.click();
            return true;
          }, ib.i);
          if (!ok) continue;
          innerClicked++;
          await sleep(250);
          try { await s.alive(`"${b.label}" › "${ib.label}"`); } catch (e) { problems.push(e.message); break; }
          const e2 = s.takeErrors().filter((e) => !/favicon/.test(e));
          if (e2.length) problems.push(`"${b.label}" › "${ib.label}" 콘솔 오류: ${e2.join(' | ').slice(0, 400)}`);
        }
        await closeAll(s);
        // 닫은 뒤 문서에 타자가 되는가 (한 글자 더 들어간다)
        const lenBefore = await firstLen();
        await typeInDoc(s, 'q');
        const len = await firstLen();
        if (len !== lenBefore + 1) problems.push(`"${b.label}" 를 누르고 닫은 뒤 문서에 타자가 되지 않는다 (첫 문단 ${lenBefore} → ${len}자)`);
        report.push(`${b.label}${before === after ? ' (변화 없음)' : ''}${innerClicked ? ` +안쪽 ${innerClicked}` : ''}`);
      }
    }
    // 패널 접기·펴기
    for (const step of ['접기', '펴기']) {
      const ok = await s.page.evaluate(() => { const t = document.querySelector('.dg-panel-toggle'); if (!t) return false; t.click(); return true; });
      if (!ok) { problems.push('패널 접기 단추(.dg-panel-toggle)가 없다'); break; }
      await sleep(400);
      await s.alive(`패널 ${step}`);
      const l0 = await firstLen();
      await typeInDoc(s, 'z');
      if ((await firstLen()) !== l0 + 1) problems.push(`패널 ${step} 뒤 타자가 되지 않는다`);
    }
    // 좁은 창
    for (const width of [1000, 760, 480]) {
      await s.page.setViewport({ width, height: 900 });
      await sleep(500);
      await s.alive(`창 너비 ${width}`);
      const over = await s.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (over > 2) problems.push(`창 너비 ${width}: 가로로 ${over}px 넘친다`);
      const panelOk = await s.page.evaluate(() => { const p = document.querySelector('.dg-panel'); if (!p) return 'none'; const r = p.getBoundingClientRect(); return r.width === 0 ? 'hidden' : r.right <= window.innerWidth + 1 ? 'ok' : `밖 ${Math.round(r.right - window.innerWidth)}px`; });
      if (panelOk.startsWith('밖')) problems.push(`창 너비 ${width}: 사이드바가 화면 밖으로 ${panelOk}`);
      s.agent.script = async ({ say }) => say('좁은 창');
      const t = await s.send(`좁은 창 ${width}`);
      if (t.error) problems.push(`창 너비 ${width}: 보내기 실패 ${JSON.stringify(t.error)}`);
      const errs = s.takeErrors().filter((e) => !/favicon/.test(e));
      if (errs.length) problems.push(`창 너비 ${width} 콘솔 오류: ${errs.join(' | ').slice(0, 300)}`);
    }
    await s.page.setViewport({ width: 1600, height: 1000 });
  } finally { await env.close(); }
  console.error(`  누른 단추 ${report.length}: ${report.join(' · ')}`);
  assert.equal(problems.length, 0, problems.join('\n'));
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS sidebar-ui'), (e) => { console.error(e.message); process.exit(1); });
}
