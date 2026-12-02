// 다른 영역 에이전트가 넘긴 교차 결함 — 각각 실패하는 시험으로 굳힌 뒤 고친다.
import { clickButtonText, insertTableByDialog } from '../table/lib.mjs';
import {
  boundaryState, Checks, clickInDocument, inPage, key, newDoc, realErrors, sleep, T, toasts, typeText, waitFor,
} from './lib.mjs';

async function runCmd(ed, id, params) {
  return ed.page.evaluate((id, params) => window.rhwpStudio.automation.execute(id, params ?? {}, { allowDialog: true }), id, params ?? null);
}

/** 표를 하나 넣는다(커서 자리). 준비용 — 엔진 API */
async function insertTable(ed, rows, cols) {
  await runCmd(ed, 'table:create', { rows, cols }).catch(() => null);
  await sleep(300);
}

async function tableCount(ed) {
  return inPage(ed, (ih, wasm) => {
    let n = 0;
    for (let p = 0; p < wasm.pageCount; p++) n += wasm.getPageControlLayout(p).controls.filter((c) => c.type === 'table').length;
    return n;
  });
}

async function visibleDialogs(ed) {
  return ed.page.evaluate(() => [...document.querySelectorAll('.dialog-wrap')].filter((d) => d.getClientRects().length).map((d) => (d.querySelector('.dialog-title')?.textContent ?? '') + '|' + d.textContent.slice(0, 160)));
}

export default [
  T('표 만들기: 1만 칸 이상은 만들기 전에 지연을 알리고 묻는다(취소하면 표 없음, 작은 표는 묻지 않음)', async ({ ed }) => {
    const c = new Checks();
    await newDoc(ed);
    await insertTableByDialog(ed, 200, 100);
    await sleep(300);
    await ed.alive('큰 표 확인 창');
    const d = await visibleDialogs(ed);
    console.log(`      [관찰] 창=${JSON.stringify(d)}`);
    c.ok(d.some((x) => /큰 표|오래 걸/.test(x)), `큰 표 확인 창이 떠야 한다: ${JSON.stringify(d)}`);
    c.eq(await tableCount(ed), 0, '묻는 동안 표는 아직 없다');
    // 취소
    if (d.some((x) => /큰 표|오래 걸/.test(x))) {
      await clickButtonText(ed, '취소', '.dialog-wrap');
      await sleep(300);
      c.eq(await tableCount(ed), 0, '취소하면 표를 만들지 않는다');
      // 표 만들기 창은 남아 있어 줄 수를 고칠 수 있다 → 3×3 으로 고쳐 만든다
      const inputs = await ed.page.$$('.dialog-wrap input[type="number"]');
      c.ok(inputs.length >= 2, '표 만들기 창이 남아 있다');
      if (inputs.length >= 2) {
        for (const [inp, v] of [[inputs[0], 3], [inputs[1], 3]]) {
          await inp.focus();
          await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('a'); await ed.page.keyboard.up('Control');
          await ed.page.keyboard.type(String(v));
        }
        await clickButtonText(ed, '만들기', '.dialog-wrap');
        await sleep(500);
        c.eq(await tableCount(ed), 1, '작은 표는 묻지 않고 만든다');
      }
    }
    c.eq(realErrors(ed.takeConsoleErrors()), [], '콘솔 오류');
    c.done();
  }),

  T('표 붙이기: 다음 표가 없으면 이유를 알리고 문서는 막히지 않는다', async ({ ed }) => {
    const c = new Checks();
    await newDoc(ed);
    // 리본 표 격자 대신 준비는 엔진 경로 — 표 하나만 있는 문서
    await inPage(ed, (ih) => ih.executeOperation({
      kind: 'snapshot', operationType: 'e2eTable',
      operation: (wasm) => { wasm.createTable(0, 0, 0, 2, 2); return ih.getCursorPosition(); },
    }));
    await sleep(300);
    c.eq(await tableCount(ed), 1, '준비: 표 1개');
    // 표 안 첫 칸을 누른다
    const cell = await inPage(ed, (ih, wasm) => {
      const t = wasm.getPageControlLayout(0).controls.find((x) => x.type === 'table');
      const sc = ih.container.querySelector('#scroll-content');
      const zoom = ih.viewportManager.getZoom();
      const r = sc.getBoundingClientRect();
      return { x: r.left + ih.virtualScroll.getPageLeftResolved(0, sc.clientWidth) + (t.x + 10) * zoom, y: r.top + ih.virtualScroll.getPageOffset(0) + (t.y + 6) * zoom };
    });
    await ed.page.mouse.click(cell.x, cell.y);
    await sleep(200);
    const inTable = await inPage(ed, (ih) => ih.getCursorPosition()?.parentParaIndex !== undefined);
    c.ok(inTable, '준비: 커서가 표 안');
    await ed.takeConsoleErrors();
    // 단축키 Ctrl+M,Z 대신 명령으로(차림표·리본과 같은 dispatcher)
    await ed.page.evaluate(() => { try { void Promise.resolve(window.rhwpStudio.automation.execute('table:attach', {}, { allowDialog: true })).catch(() => {}); } catch { /* 결과는 화면으로 본다 */ } });
    await sleep(600);
    await ed.alive('표 붙이기(다음 표 없음)');
    const msgs = await toasts(ed);
    console.log(`      [관찰] 알림=${JSON.stringify(msgs)}, 경계=${await boundaryState(ed)}`);
    c.ok(msgs.some((m) => /붙일 다음 표가 없습니다/.test(m)), `"붙일 다음 표가 없습니다" 알림이 떠야 한다: ${JSON.stringify(msgs)}`);
    c.eq(await boundaryState(ed), 'ready', '문서가 막히면 안 된다');
    c.eq(realErrors(ed.takeConsoleErrors()), [], '콘솔 오류가 없어야 한다(예상된 거절)');
    await typeText(ed, 'k');
    c.ok(await inPage(ed, (ih, wasm) => wasm.searchAllText('k', true, true).length > 0), '계속 타자된다');
    c.done();
  }),
];
