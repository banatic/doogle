// 저장 경계: 한글 조합 중 Ctrl+S, 저장 뒤 되돌리기 → "저장 안 됨", 저장 뒤 바로 닫기.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  checkHealthy, clickInDocument, clickModal, createDesk, focusedDirty, hasModal, key, openDeskEditor, openNative, REPO_ROOT, sleep, tabs, tempDir,
  typeText, waitFocusedName, waitFor, waitModal, waitTabCount,
} from './lib.mjs';

const S = (p) => path.join(REPO_ROOT, p);
const count = (ed, s) => ed.page.evaluate((n) => window.__wasm.searchAllText(n, true, true).length, s);

export const tests = [
  {
    name: '창 닫기 → "저장": 연 파일은 그 자리에, 새 문서는 OS 저장 대화상자 경로에 쓰고 창이 닫힌다',
    async run({ browser, url }) {
      const dir = await tempDir('close-save');
      const a = path.join(dir, 'close-a.hwp');
      const n = path.join(dir, 'new-saved.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), a);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, a);
        await waitFocusedName(ed, 'close-a.hwp');
        await clickInDocument(ed, 120);
        await typeText(ed, 'CLOSESAVE');
        await key(ed, 'Alt+KeyN');
        await waitTabCount(ed, 2);
        await clickInDocument(ed, 120);
        await typeText(ed, 'NEWCLOSE');
        desk.nextSave = n;
        await ed.page.evaluate(() => window.__deskEmit('doogle://close-requested', null));
        await waitModal(ed);
        await clickModal(ed, '저장');
        await waitModal(ed, 20_000);
        await clickModal(ed, '저장');
        await waitFor(() => desk.closeConfirmed > 0, 30_000, `저장을 골랐는데 창이 닫히지 않았습니다(쓰기 ${desk.writes()})`);
        assert.deepEqual([...desk.writes()].sort(), [a, n].sort());
        await checkHealthy(ed, '창 닫기 저장');
      } finally {
        await ed.close();
      }
      // 저장된 파일 확인(새 화면)
      const ed2 = await openDeskEditor(browser, url, createDesk());
      try {
        await openNative(ed2, a);
        await waitFocusedName(ed2, 'close-a.hwp');
        assert.equal(await count(ed2, 'CLOSESAVE'), 1);
        await openNative(ed2, n);
        await waitFocusedName(ed2, 'new-saved.hwp');
        assert.equal(await count(ed2, 'NEWCLOSE'), 1);
      } finally {
        await ed2.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '단축키: Ctrl+O(데스크탑 열기 대화상자) · Ctrl+Shift+S(다른 이름으로 저장) · 문서 없을 때 Ctrl+O',
    async run({ browser, url }) {
      const dir = await tempDir('keys');
      const a = path.join(dir, 'keys.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), a);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        // 시작 화면의 "열기…" 단추
        const openBtn = await ed.page.evaluate(() => {
          const b = [...document.querySelectorAll('.dg-ce-btn')].find((x) => x.textContent.includes('열기'));
          const r = b?.getBoundingClientRect();
          return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
        });
        assert.ok(openBtn, '시작 화면에 열기 단추가 없습니다');
        desk.openQueue.push(null); // OS 대화상자에서 취소
        await ed.page.mouse.click(openBtn.x, openBtn.y);
        await waitFor(() => desk.count('pick_open_file') === 1, 5000, '시작 화면의 "열기…" 를 눌렀는데 열기 대화상자가 뜨지 않습니다');
        // 문서가 없을 때(시작 화면) Ctrl+O
        await ed.page.mouse.click(400, 500);
        desk.openQueue.push(a);
        await key(ed, 'Control+KeyO');
        await waitFor(() => desk.count('pick_open_file') === 2, 5000, '시작 화면에서 Ctrl+O 가 열기 대화상자를 띄우지 않습니다');
        await waitFocusedName(ed, 'keys.hwp');
        await clickInDocument(ed, 120);
        desk.openQueue.push(null);
        await key(ed, 'Control+KeyO');
        await waitFor(() => desk.count('pick_open_file') === 3, 5000, '문서 안에서 Ctrl+O 가 열기 대화상자를 띄우지 않았습니다');
        await key(ed, 'Control+Shift+KeyS');
        await waitModal(ed, 5000);
        await clickModal(ed, '취소');
        assert.equal(await hasModal(ed), false);
        await checkHealthy(ed, '단축키');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '한글을 조합하는 중에 Ctrl+S → 조합 중이던 글자까지 저장된다',
    async run({ browser, url }) {
      const dir = await tempDir('ime-save');
      const file = path.join(dir, 'ime.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), file);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, file);
        await waitFocusedName(ed, 'ime.hwp');
        await clickInDocument(ed, 120);
        const cdp = await ed.page.createCDPSession();
        // "가나" 를 확정하고 "다" 를 조합하는 중(밑줄 상태)에 저장
        await cdp.send('Input.imeSetComposition', { text: '가', selectionStart: 1, selectionEnd: 1 });
        await cdp.send('Input.insertText', { text: '가' });
        await cdp.send('Input.imeSetComposition', { text: '나', selectionStart: 1, selectionEnd: 1 });
        await cdp.send('Input.insertText', { text: '나' });
        await cdp.send('Input.imeSetComposition', { text: '다', selectionStart: 1, selectionEnd: 1 });
        await sleep(200);
        await key(ed, 'Control+KeyS');
        await waitFor(() => desk.writes().length > 0 || ed.dialogs.length > 0, 15_000, '조합 중 Ctrl+S 가 저장하지 않았습니다');
        await sleep(500);
        await cdp.detach();
        await ed.alive('조합 중 저장');
        const live = await count(ed, '가나다');
        await key(ed, 'Control+KeyW');
        await sleep(300);
        if (await hasModal(ed)) await clickModal(ed, /저장 안 함/);
        await waitTabCount(ed, 0);
        await openNative(ed, file);
        await waitFocusedName(ed, 'ime.hwp');
        const saved = { 가나다: await count(ed, '가나다'), 가나: await count(ed, '가나') };
        assert.equal(saved.가나, 1, `확정한 글자도 저장되지 않았습니다: ${JSON.stringify(saved)} (화면 ${live})`);
        assert.equal(saved.가나다, live, `화면에는 "가나다" ${live}개인데 저장된 파일에는 ${saved.가나다}개 — 조합 중이던 글자가 저장에서 빠졌습니다`);
        await checkHealthy(ed, '조합 중 저장');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '저장한 뒤 되돌리기 → "저장 안 됨" 이 되고, 닫을 때 묻는다(파일과 화면이 다르다)',
    async run({ browser, url }) {
      const dir = await tempDir('undo-after-save');
      const file = path.join(dir, 'undo.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), file);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, file);
        await waitFocusedName(ed, 'undo.hwp');
        await clickInDocument(ed, 120);
        await typeText(ed, 'UNDOSAVE');
        await key(ed, 'Control+KeyS');
        await waitFor(async () => !(await focusedDirty(ed)), 15_000, '저장이 끝나지 않았습니다');
        for (let i = 0; i < 10; i++) await key(ed, 'Control+KeyZ');
        await sleep(400);
        assert.equal(await count(ed, 'UNDOSAVE'), 0, '되돌리기가 먹지 않았습니다');
        assert.equal(await focusedDirty(ed), true, '저장한 뒤 되돌렸는데 "저장됨" 으로 남았습니다 — 닫으면 묻지 않고 파일과 다른 화면을 버린다');
        await key(ed, 'Control+KeyW');
        await waitModal(ed, 5000);
        await clickModal(ed, '취소');
        // 다시 하기로 저장한 상태와 같아져도 dirty 는 남아도 된다(한컴 한글도 수정됨으로 둔다)
        await checkHealthy(ed, '저장 뒤 되돌리기');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '저장 직후 바로 탭 닫기 → 묻지 않고 닫히며 파일에는 저장한 내용',
    async run({ browser, url }) {
      const dir = await tempDir('save-close');
      const file = path.join(dir, 'sc.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), file);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, file);
        await waitFocusedName(ed, 'sc.hwp');
        await clickInDocument(ed, 120);
        await typeText(ed, 'SAVECLOSE');
        desk.delays.save_file = 800;
        await key(ed, 'Control+KeyS');
        await sleep(100);
        await key(ed, 'Control+KeyW'); // 쓰는 도중 닫기
        await sleep(300);
        // 아직 저장 중이면 문서는 dirty — 묻는 창이 뜨면 "저장"을 고른다(저장이 두 번 돌아도 내용은 같아야 한다)
        if (await hasModal(ed)) await clickModal(ed, '저장');
        await waitTabCount(ed, 0, 20_000);
        await sleep(1200);
        desk.delays.save_file = 0;
        await openNative(ed, file);
        await waitFocusedName(ed, 'sc.hwp');
        assert.equal(await count(ed, 'SAVECLOSE'), 1, '저장 직후 닫은 문서의 파일에 편집이 없습니다');
        await checkHealthy(ed, '저장 직후 닫기');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
];
