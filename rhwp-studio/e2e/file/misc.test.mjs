// 새 문서·최근 문서·백스테이지·인쇄/PDF·내보내기·탐색기에서 열기(실행 중 열기 요청).
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  checkHealthy, clickInDocument, clickModal, createDesk, firstPageInk, hasModal, key, modalButtons, openDeskEditor, openNative, REPO_ROOT, runCommand,
  sleep, tabs, tempDir, typeText, waitFocusedName, waitFor, waitModal, waitTabCount, clickTab, toasts,
} from './lib.mjs';

const S = (p) => path.join(REPO_ROOT, p);

async function openBackstage(ed) {
  const ok = await ed.page.evaluate(() => {
    const b = document.getElementById('dg-tab-file');
    if (!b || !b.getClientRects().length) return false;
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  assert.ok(ok, '리본에 "파일" 단추가 없습니다');
  await ed.page.mouse.click(ok.x, ok.y);
  await ed.page.waitForSelector('.dg-backstage', { visible: true, timeout: 10_000 });
}

export const tests = [
  {
    name: '새 문서: 탭 + 단추·Alt+N, 손대지 않은 새 문서 탭은 다른 문서를 열면 그 자리를 내준다',
    async run({ browser, url }) {
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        await runCommand(ed, 'file:new-doc');
        await waitTabCount(ed, 1);
        let t = await tabs(ed);
        assert.equal(t.sessions[0].name, '새 문서.hwp');
        assert.equal(t.sessions[0].dirty, false);
        // 손대지 않은 새 문서 → 다른 문서를 열면 새 문서 탭은 닫힌다(한 탭만)
        await openNative(ed, S('rhwp-studio/public/samples/shift-return.hwp'));
        await waitFocusedName(ed, 'shift-return.hwp');
        await sleep(300);
        t = await tabs(ed);
        assert.deepEqual(t.sessions.map((s) => s.name), ['shift-return.hwp'], `손대지 않은 새 문서 탭이 남았습니다: ${t.sessions.map((s) => s.name)}`);
        // 탭 줄의 + 단추
        const plus = await ed.page.evaluate(() => { const r = document.querySelector('.dg-doctab-action').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
        await ed.page.mouse.click(plus.x, plus.y);
        await waitTabCount(ed, 2);
        await waitFocusedName(ed, '새 문서.hwp');
        // 새 문서에 바로 칠 수 있다
        await clickInDocument(ed);
        await typeText(ed, 'NEWDOCTYPED');
        await sleep(200);
        assert.ok(await ed.page.evaluate(() => window.__wasm.searchAllText('NEWDOCTYPED', true, true).length === 1), '새 문서에 친 글이 없습니다');
        // 손댄 새 문서는 다른 문서를 열어도 남는다
        await openNative(ed, S('rhwp-studio/public/samples/number-bullet.hwp'));
        await waitFocusedName(ed, 'number-bullet.hwp');
        t = await tabs(ed);
        assert.equal(t.sessions.length, 3, '편집한 새 문서 탭이 사라졌습니다');
        // Alt+N
        await key(ed, 'Alt+KeyN');
        await waitTabCount(ed, 4);
        await waitFocusedName(ed, '새 문서.hwp');
        assert.ok(await firstPageInk(ed) >= 0);
        await checkHealthy(ed, '새 문서');
      } finally {
        await ed.close();
      }
    },
  },
  {
    name: '백스테이지: 열고 닫기(Esc), 최근 문서 카드로 닫은 문서 다시 열기, 저장 명령 상태',
    async run({ browser, url, log }) {
      const dir = await tempDir('backstage');
      const a = path.join(dir, '가나다.hwp');
      const b = path.join(dir, 'second.hwpx');
      await fs.copyFile(S('rhwp-studio/public/samples/biz_plan.hwp'), a);
      await fs.copyFile(S('rhwp-studio/public/samples/form-002.hwpx'), b);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        // 문서 없이 백스테이지
        await openBackstage(ed);
        const emptyState = await ed.page.evaluate(() => ({
          items: [...document.querySelectorAll('.dg-bs-item')].map((b) => ({ t: b.textContent.trim(), off: b.getAttribute('aria-disabled') === 'true' })),
          empty: !!document.querySelector('.dg-bs-empty'),
        }));
        log(JSON.stringify(emptyState.items));
        assert.ok(emptyState.empty, '최근 문서가 없을 때 안내가 없습니다');
        const save = emptyState.items.find((i) => /^저장(Ctrl|$)/.test(i.t));
        assert.ok(save?.off, '문서가 없는데 저장이 켜져 있습니다');
        await ed.page.keyboard.press('Escape');
        await waitFor(async () => !(await ed.page.$('.dg-backstage')), 5000, 'Esc 로 백스테이지가 닫히지 않았습니다');
        // 두 문서를 열고 하나 닫기
        for (const f of [a, b]) { await openNative(ed, f); await waitFocusedName(ed, path.basename(f)); }
        await key(ed, 'Control+KeyW');
        await waitTabCount(ed, 1);
        await openBackstage(ed);
        await waitFor(() => ed.page.evaluate(() => document.querySelectorAll('.dg-bs-recent-item').length >= 2), 5000, '최근 문서 카드가 생기지 않았습니다');
        const recents = await ed.page.evaluate(() => [...document.querySelectorAll('.dg-bs-recent-item')].map((r) => r.querySelector('.dg-bs-recent-name b').textContent));
        log('최근 문서:', recents);
        assert.deepEqual(recents.slice(0, 2), ['second.hwpx', '가나다.hwp']);
        // 닫은 문서 카드 누르기 → 경로로 바로 열린다(대화상자 없음), 저장도 그 자리
        const card = await ed.page.evaluate(() => {
          const r = [...document.querySelectorAll('.dg-bs-recent-open')].find((x) => x.textContent.includes('second.hwpx')).getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        });
        await ed.page.mouse.click(card.x, card.y);
        await waitFocusedName(ed, 'second.hwpx');
        assert.equal(desk.count('pick_open_file'), 2, '최근 문서를 여는데 열기 대화상자가 떴습니다');
        assert.equal(await ed.page.$('.dg-backstage'), null, '카드를 눌렀는데 백스테이지가 남았습니다');
        await clickInDocument(ed, 150);
        await typeText(ed, 'RECENTSAVE');
        await key(ed, 'Control+KeyS');
        await waitFor(() => desk.writes().length === 1, 15_000, '최근 문서로 연 문서의 저장이 되지 않았습니다');
        assert.equal(desk.writes()[0], b);
        // 이미 열린 문서의 카드 → 새 탭 없이 그리로
        await openBackstage(ed);
        const cardA = await ed.page.evaluate(() => {
          const r = [...document.querySelectorAll('.dg-bs-recent-open')].find((x) => x.textContent.includes('가나다.hwp')).getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        });
        await ed.page.mouse.click(cardA.x, cardA.y);
        await waitFocusedName(ed, '가나다.hwp');
        assert.equal((await tabs(ed)).sessions.length, 2);
        await checkHealthy(ed, '백스테이지');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '시작 화면의 최근 문서: 모두 닫으면 목록이 보이고 누르면 대화상자 없이 그 경로로 열린다',
    async run({ browser, url }) {
      const dir = await tempDir('start-recent');
      const a = path.join(dir, 'start-a.hwp');
      const b = path.join(dir, 'start-b.hwpx');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), a);
      await fs.copyFile(S('rhwp-studio/public/samples/form-002.hwpx'), b);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        for (const f of [a, b]) { await openNative(ed, f); await waitFocusedName(ed, path.basename(f)); }
        for (let n = 2; n > 0; n--) { await key(ed, 'Control+KeyW'); await waitTabCount(ed, n - 1); }
        await waitFor(() => ed.page.evaluate(() => document.querySelectorAll('.dg-ce-recent-item').length >= 2), 10_000, '시작 화면에 최근 문서가 보이지 않습니다');
        const names = await ed.page.evaluate(() => [...document.querySelectorAll('.dg-ce-recent-name')].map((n) => n.textContent));
        assert.deepEqual(names.slice(0, 2), ['start-b.hwpx', 'start-a.hwp']);
        const picks = desk.count('pick_open_file');
        const box = await ed.page.evaluate(() => { const r = [...document.querySelectorAll('.dg-ce-recent-item')].find((x) => x.textContent.includes('start-a.hwp')).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
        await ed.page.mouse.click(box.x, box.y);
        await waitFocusedName(ed, 'start-a.hwp');
        assert.equal(desk.count('pick_open_file'), picks, '최근 문서를 눌렀는데 열기 대화상자가 떴습니다');
        assert.equal((await tabs(ed)).sessions[0].handle, a, '최근 문서로 연 문서의 저장 자리가 원래 경로가 아닙니다');
        await checkHealthy(ed, '시작 화면 최근 문서');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '사라진 파일의 최근 문서 카드 → 알림, 빈 탭 없음, 멈춤 없음',
    async run({ browser, url }) {
      const dir = await tempDir('recent-missing');
      const a = path.join(dir, 'gone.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), a);
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        await openNative(ed, a);
        await waitFocusedName(ed, 'gone.hwp');
        await key(ed, 'Control+KeyW');
        await waitTabCount(ed, 0);
        await fs.rm(a);
        await openBackstage(ed);
        await waitFor(() => ed.page.evaluate(() => !!document.querySelector('.dg-bs-recent-item--missing')), 5000, '사라진 파일 표시가 없습니다');
        const card = await ed.page.evaluate(() => { const r = document.querySelector('.dg-bs-recent-open').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
        await ed.page.mouse.click(card.x, card.y);
        await waitFor(() => ed.page.evaluate(() => [...document.querySelectorAll('#rhwp-toast-container > *, .dg-toast')].length > 0), 10_000, '사라진 파일을 열려 했는데 알림이 없습니다');
        await sleep(500);
        assert.equal((await tabs(ed)).sessions.length, 0, '사라진 파일인데 탭이 생겼습니다');
        await ed.alive('사라진 최근 문서');
        ed.takeConsoleErrors();
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '인쇄(데스크탑)·PDF로 저장 대화상자·HTML/Word 내보내기 — 멈춤·오류 없음',
    async run({ browser, url }) {
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        await openNative(ed, S('rhwp-studio/public/samples/kps-ai.hwp'));
        await waitFocusedName(ed, 'kps-ai.hwp');
        const t0 = Date.now();
        // 인쇄 — 77쪽을 준비한 뒤 OS 인쇄 대화상자(헤드리스는 바로 돌아온다). 준비가 끝나면 상태 표시줄이 원래대로 돌아온다
        const status0 = await ed.page.evaluate(() => document.getElementById('sb-message')?.textContent ?? '');
        await runCommand(ed, 'file:print');
        await ed.alive('인쇄 시작', 30_000);
        await waitFor(() => ed.page.evaluate((s) => (document.getElementById('sb-message')?.textContent ?? '') === s, status0), 120_000, '인쇄 준비가 끝나지 않았습니다');
        const printMs = Date.now() - t0;
        await ed.alive('인쇄', 30_000);
        // PDF 로 저장 → 안내 대화상자 → 취소
        await runCommand(ed, 'file:print-to-pdf');
        const btns = await waitModal(ed, 30_000).catch(async (e) => { throw new Error(`${e.message} — 알림: ${(await ed.page.evaluate(() => [...document.querySelectorAll('#rhwp-toast-container > *')].map((n) => n.textContent).join(' | ')))}`); });
        await clickModal(ed, '취소');
        assert.equal(await hasModal(ed), false);
        // 인쇄 작업이 끝나지 않고 남아 있으면 두 번째 인쇄가 "이미 인쇄 중" 으로 막힌다
        await runCommand(ed, 'file:print-to-pdf');
        await waitModal(ed);
        await clickModal(ed, '취소');
        // 내보내기
        await runCommand(ed, 'file:export-html');
        await sleep(1500);
        await ed.alive('HTML 내보내기');
        await runCommand(ed, 'file:export-doc');
        await sleep(1500);
        await ed.alive('Word 내보내기');
        assert.deepEqual(ed.dialogs, [], `내보내기가 실패를 알렸습니다: ${JSON.stringify(ed.dialogs)}`);
        await checkHealthy(ed, `인쇄·내보내기(인쇄 준비 ${printMs}ms, PDF 단추 ${btns})`);
      } finally {
        await ed.close();
      }
    },
  },
  {
    name: '실행 중 탐색기에서 연 파일(열기 요청) → 새 탭으로 열림, 이미 열린 파일이면 그 탭',
    async run({ browser, url }) {
      const dir = await tempDir('open-request');
      const a = path.join(dir, 'req-a.hwp');
      const b = path.join(dir, 'req-b.hwpx');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), a);
      await fs.copyFile(S('rhwp-studio/public/samples/form-002.hwpx'), b);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        desk.openRequests.push(a);
        await ed.page.evaluate(() => window.__deskEmit('doogle://open-request', null));
        await waitFocusedName(ed, 'req-a.hwp');
        desk.openRequests.push(b, a);
        await ed.page.evaluate(() => window.__deskEmit('doogle://open-request', null));
        await waitFor(async () => (await tabs(ed)).sessions.length === 2 && !(await tabs(ed)).opening, 30_000, '두 파일 열기 요청이 처리되지 않았습니다');
        await sleep(1500);
        const t = await tabs(ed);
        assert.deepEqual(t.sessions.map((s) => s.name).sort(), ['req-a.hwp', 'req-b.hwpx']);
        await checkHealthy(ed, '열기 요청');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '여는 도중에 또 열기(탐색기에서 여러 파일을 잇달아 열기·큰 문서 여는 중 열기) → 모두 열린다',
    async run({ browser, url }) {
      const dir = await tempDir('open-busy');
      const big = path.join(dir, 'big.hwp');
      const a = path.join(dir, 'busy-a.hwp');
      const b = path.join(dir, 'busy-b.hwpx');
      const c = path.join(dir, 'busy-c.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/kps-ai.hwp'), big);
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), a);
      await fs.copyFile(S('rhwp-studio/public/samples/form-002.hwpx'), b);
      await fs.copyFile(S('rhwp-studio/public/samples/number-bullet.hwp'), c);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        // 탐색기에서 파일 셋을 잇달아 연다 — 요청이 하나씩 따로 온다
        for (const f of [big, a, b]) {
          desk.openRequests.push(f);
          await ed.page.evaluate(() => window.__deskEmit('doogle://open-request', null));
          await sleep(50);
        }
        await waitFor(async () => { const t = await tabs(ed); return t.sessions.length >= 3 && !t.opening && t.sessions.every((s) => s.ready); }, 60_000,
          `잇단 열기 요청이 모두 열리지 않았습니다: ${JSON.stringify((await tabs(ed)).sessions.map((s) => s.name))} 알림: ${await ed.page.evaluate(() => [...document.querySelectorAll('.dg-toast, #rhwp-toast-container > *')].map((n) => n.textContent).join(' | '))}`);
        let t = await tabs(ed);
        assert.deepEqual(t.sessions.map((s) => s.name).sort(), ['big.hwp', 'busy-a.hwp', 'busy-b.hwpx']);
        // 큰 문서를 다시 여는 것이 아니라, 큰 문서를 닫고 다시 열면서 곧바로 다른 문서도 연다(열기 단추 두 번)
        await clickTab(ed, t.tabEls.findIndex((x) => x.label === 'big.hwp'));
        await waitFocusedName(ed, 'big.hwp');
        await key(ed, 'Control+KeyW');
        await waitTabCount(ed, 2);
        await openNative(ed, big);
        await sleep(30);
        await openNative(ed, c);
        try {
          await waitFor(async () => { const x = await tabs(ed); return x.sessions.length === 4 && !x.opening && x.sessions.every((s) => s.ready); }, 60_000, '큰 문서를 여는 도중 연 문서가 열리지 않았습니다');
        } catch (error) {
          throw new Error(`${error.message}: ${JSON.stringify((await tabs(ed)).sessions.map((s) => s.name))} 알림 ${(await toasts(ed)).join('|')} 오류 ${JSON.stringify(ed.consoleErrors)}`);
        }
        t = await tabs(ed);
        assert.ok(t.sessions.some((s) => s.name === 'busy-c.hwp'));
        assert.ok(t.sessions.some((s) => s.name === 'big.hwp'));
        await checkHealthy(ed, '여는 도중 또 열기');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '같은 파일 열기 요청이 여는 도중에 두 번 오면 탭은 하나',
    async run({ browser, url }) {
      const dir = await tempDir('open-dup');
      const big = path.join(dir, 'dup.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/kps-ai.hwp'), big);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        desk.openRequests.push(big);
        await ed.page.evaluate(() => window.__deskEmit('doogle://open-request', null));
        await sleep(100);
        desk.openRequests.push(big);
        await ed.page.evaluate(() => window.__deskEmit('doogle://open-request', null));
        await waitFor(async () => { const t = await tabs(ed); return t.sessions.length >= 1 && !t.opening && t.sessions.every((s) => s.ready); }, 60_000, '열리지 않았습니다');
        await sleep(2500);
        assert.equal((await tabs(ed)).sessions.length, 1, `같은 파일이 탭 둘로 열렸습니다`);
        await checkHealthy(ed, '같은 파일 두 번 요청');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
];
