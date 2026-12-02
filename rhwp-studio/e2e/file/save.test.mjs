// 저장(데스크탑): 새 문서 저장·다시 열기, 연 파일에 그대로 저장, 다른 이름으로 저장, 형식 바꿔 저장, 쓰기 실패, 취소,
// 저장 도중 탭 전환.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  checkHealthy, clickInDocument, clickModal, clickTab, clickTabClose, createDesk, diffFingerprint, fingerprint, focusedDirty, hasModal, key,
  modalButtons, ms, openDeskEditor, openNative, REPO_ROOT, runCommand, shot, sleep, tabs, tempDir, typeText, waitFocusedName, waitFor, waitModal, waitTabCount,
} from './lib.mjs';

const KTX = path.join(REPO_ROOT, 'rhwp-studio/public/samples/basic/KTX.hwp');
const FORM = path.join(REPO_ROOT, 'rhwp-studio/public/samples/form-002.hwpx');
const SHIFT = path.join(REPO_ROOT, 'rhwp-studio/public/samples/shift-return.hwp');

/** 문서에 글이 있는가(표 칸·글상자 안 포함) */
function hasText(ed, needle) {
  return ed.page.evaluate((n) => window.__wasm.searchAllText(n, true, true).length > 0, needle);
}

async function waitClean(ed, what, timeout = 30_000) {
  await waitFor(async () => !(await focusedDirty(ed)), timeout, what);
}

/** 초점 탭을 닫는다(깨끗한 문서라 묻지 않는다) */
async function closeFocusedClean(ed) {
  const before = (await tabs(ed)).sessions.length;
  await key(ed, 'Control+KeyW');
  await waitTabCount(ed, before - 1, 15_000);
}

export const tests = [
  {
    name: '새 문서 → 글 입력 → Ctrl+S(HWP) → 닫고 다시 열기: 글·구조 같음',
    async run({ browser, url, timings }) {
      const dir = await tempDir('save-new');
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await runCommand(ed, 'file:new-doc');
        await waitTabCount(ed, 1);
        await clickInDocument(ed);
        await typeText(ed, 'DGNEW 첫 문단');
        await ed.page.keyboard.press('Enter');
        await typeText(ed, '둘째 문단 abc');
        await waitFor(() => focusedDirty(ed), 5000, '글을 쳤는데 문서가 바뀌지 않았습니다');
        await ed.alive('새 문서에 글 입력');
        const before = await fingerprint(ed);
        const target = path.join(dir, '새보고서.hwp');
        desk.nextSave = target;
        const t0 = performance.now();
        await key(ed, 'Control+KeyS');
        // 새 문서는 저장할 자리가 없다 — 저장 대화상자(OS)가 떠야 한다. 이름 묻는 화면이 먼저 뜨면 확인을 누른다.
        await waitFor(async () => desk.count('pick_save_file') > 0 || (await hasModal(ed)), 10_000, 'Ctrl+S 를 눌렀는데 아무 일도 없습니다');
        if (await hasModal(ed)) await clickModal(ed, /저장|확인/);
        await waitClean(ed, '새 문서 저장이 끝나지 않았습니다');
        timings.push({ kind: 'save-new', doc: '새보고서.hwp', ms: ms(t0) });
        assert.equal(desk.count('pick_save_file'), 1, '저장 대화상자가 한 번 떠야 합니다');
        assert.deepEqual(desk.writes(), [target]);
        const t = await tabs(ed);
        assert.equal(t.sessions[0].name, '새보고서.hwp', `탭 이름이 저장한 이름이 아닙니다: ${t.sessions[0].name}`);
        await checkHealthy(ed, '새 문서 저장');
        // 저장한 다음 Ctrl+S 는 대화상자 없이 같은 파일에 쓴다
        await clickInDocument(ed);
        await ed.page.keyboard.press('End');
        await typeText(ed, ' 추가');
        await key(ed, 'Control+KeyS');
        await waitClean(ed, '두 번째 저장이 끝나지 않았습니다');
        assert.equal(desk.count('pick_save_file'), 1, '이미 저장한 문서인데 저장 대화상자가 또 떴습니다');
        assert.deepEqual(desk.writes(), [target, target]);
        const after1 = await fingerprint(ed);
        await closeFocusedClean(ed);
        await openNative(ed, target);
        await waitFocusedName(ed, '새보고서.hwp');
        const reopened = await fingerprint(ed);
        assert.deepEqual(diffFingerprint(after1, reopened).filter((d) => !d.startsWith('pages')), [], '다시 연 문서가 저장한 것과 다릅니다');
        assert.ok(await hasText(ed, 'DGNEW 첫 문단'), '다시 연 문서에 친 글이 없습니다');
        assert.ok(await hasText(ed, '둘째 문단 abc 추가') || await hasText(ed, '추가'), '두 번째 저장 내용이 없습니다');
        assert.equal(before.paragraphs, reopened.paragraphs);
        await checkHealthy(ed, '새 문서 다시 열기');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '새 문서 → HWPX 로 저장(다른 이름으로) → 다시 열기: HWPX·글 같음',
    async run({ browser, url }) {
      const dir = await tempDir('save-hwpx');
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await runCommand(ed, 'file:new-doc');
        await waitTabCount(ed, 1);
        await clickInDocument(ed);
        await typeText(ed, 'HWPX 저장 시험 가나다');
        const before = await fingerprint(ed);
        const target = path.join(dir, '새문서.hwpx');
        desk.nextSave = target;
        await runCommand(ed, 'file:save-as-hwpx');
        await waitModal(ed);
        await clickModal(ed, /^저장$|확인/);
        await waitClean(ed, 'HWPX 저장이 끝나지 않았습니다');
        assert.deepEqual(desk.writes(), [target]);
        assert.equal((await tabs(ed)).sessions[0].name, '새문서.hwpx');
        const head = (await fs.readFile(target)).subarray(0, 2).toString('latin1');
        assert.equal(head, 'PK', 'HWPX(zip) 가 아닙니다');
        await closeFocusedClean(ed);
        await openNative(ed, target);
        await waitFocusedName(ed, '새문서.hwpx');
        const re = await fingerprint(ed);
        assert.equal(re.sourceFormat, 'hwpx');
        assert.deepEqual(diffFingerprint(before, re).filter((d) => !d.startsWith('pages')), []);
        await checkHealthy(ed, 'HWPX 저장 다시 열기');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '연 파일 편집 → Ctrl+S 는 그 파일에 쓴다(대화상자 없음) → 다시 열면 편집이 있다',
    async run({ browser, url, timings }) {
      const dir = await tempDir('save-inplace');
      const file = path.join(dir, 'ktx.hwp');
      await fs.copyFile(KTX, file);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, file);
        await waitFocusedName(ed, 'ktx.hwp');
        const original = await fs.readFile(file);
        await clickInDocument(ed, 120);
        await typeText(ed, 'DGINPLACE');
        await waitFor(() => focusedDirty(ed), 5000, '편집이 반영되지 않았습니다');
        const edited = await fingerprint(ed);
        const t0 = performance.now();
        await key(ed, 'Control+KeyS');
        await waitClean(ed, 'Ctrl+S 가 끝나지 않았습니다');
        timings.push({ kind: 'save-inplace', doc: 'KTX.hwp', ms: ms(t0) });
        assert.equal(desk.count('pick_save_file'), 0, '연 파일인데 저장 대화상자가 떴습니다');
        assert.deepEqual(desk.writes(), [file]);
        assert.ok(!(await fs.readFile(file)).equals(original));
        await closeFocusedClean(ed);
        await openNative(ed, file);
        await waitFocusedName(ed, 'ktx.hwp');
        assert.ok(await hasText(ed, 'DGINPLACE'), '저장한 파일에 편집이 없습니다');
        assert.deepEqual(diffFingerprint(edited, await fingerprint(ed)).filter((d) => !d.startsWith('pages')), []);
        await checkHealthy(ed, '그 자리 저장 다시 열기');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '쓰기 실패(잠긴 파일) → 알림, "저장 안 됨" 유지, 파일 그대로 → 풀린 뒤 다시 저장 성공',
    async run({ browser, url }) {
      const dir = await tempDir('save-locked');
      const file = path.join(dir, 'locked.hwp');
      await fs.copyFile(SHIFT, file);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, file);
        await waitFocusedName(ed, 'locked.hwp');
        const original = await fs.readFile(file);
        await clickInDocument(ed, 120);
        await typeText(ed, 'LOCKTEST');
        desk.locked.add(file);
        await key(ed, 'Control+KeyS');
        await waitFor(() => ed.dialogs.length > 0, 15_000, '저장이 실패했는데 알림이 없습니다');
        await sleep(400);
        assert.match(ed.dialogs.at(-1).message, /다른 프로세스가 파일을 사용 중/);
        assert.equal(await focusedDirty(ed), true, '실패했는데 "저장됨"이 됐습니다');
        assert.ok((await fs.readFile(file)).equals(original), '실패한 저장이 파일을 건드렸습니다');
        assert.equal((await tabs(ed)).tabEls[0].dirty, true, '탭에 저장 안 함 표시가 없습니다');
        await ed.alive('쓰기 실패 뒤');
        ed.takeConsoleErrors();
        desk.locked.clear();
        await key(ed, 'Control+KeyS');
        await waitClean(ed, '잠금이 풀린 뒤 저장이 되지 않았습니다');
        assert.ok(!(await fs.readFile(file)).equals(original));
        await checkHealthy(ed, '잠금 풀린 뒤 저장');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '다른 이름으로 저장 취소(대화상자 닫기) → 아무것도 안 바뀜, 오류 없음',
    async run({ browser, url }) {
      const dir = await tempDir('save-cancel');
      const file = path.join(dir, 'cancel.hwp');
      await fs.copyFile(SHIFT, file);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, file);
        await waitFocusedName(ed, 'cancel.hwp');
        await clickInDocument(ed, 120);
        await typeText(ed, 'CANCELTEST');
        desk.nextSave = null; // OS 대화상자에서 취소
        await runCommand(ed, 'file:save-as');
        await waitModal(ed);
        await clickModal(ed, /^저장$|확인/);
        await waitFor(() => desk.count('pick_save_file') > 0, 10_000, 'OS 저장 대화상자가 뜨지 않았습니다');
        await sleep(800);
        assert.equal(await focusedDirty(ed), true);
        assert.deepEqual(desk.writes(), []);
        assert.deepEqual(ed.dialogs, [], '취소했는데 알림이 떴습니다');
        assert.equal((await tabs(ed)).sessions[0].name, 'cancel.hwp');
        assert.equal(await hasModal(ed), false, '취소 뒤에 대화상자가 남았습니다');
        await checkHealthy(ed, '다른 이름으로 저장 취소');
        // 이름 묻는 화면에서 취소
        await runCommand(ed, 'file:save-as');
        await waitModal(ed);
        await clickModal(ed, '취소');
        assert.equal(await hasModal(ed), false);
        assert.equal(desk.count('pick_save_file'), 1);
        await checkHealthy(ed, '이름 화면 취소');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: 'HWP → HWPX 로 바꿔 저장: 새 파일, 원본 그대로, 그 뒤 Ctrl+S 는 HWPX 로 · HWPX → HWP 도',
    async run({ browser, url }) {
      const dir = await tempDir('save-convert');
      const a = path.join(dir, 'ktx.hwp');
      const ax = path.join(dir, 'ktx.hwpx');
      const b = path.join(dir, 'form.hwpx');
      const bh = path.join(dir, 'form.hwp');
      await fs.copyFile(KTX, a);
      await fs.copyFile(FORM, b);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        // HWP → HWPX
        await openNative(ed, a);
        await waitFocusedName(ed, 'ktx.hwp');
        const aBytes = await fs.readFile(a);
        const fpA = await fingerprint(ed);
        desk.nextSave = ax;
        await runCommand(ed, 'file:save-as-hwpx');
        await waitModal(ed);
        await clickModal(ed, /^저장$|확인/);
        await waitFor(() => desk.writes().length === 1, 20_000, 'HWPX 로 저장되지 않았습니다');
        await sleep(300);
        assert.deepEqual(desk.writes(), [ax]);
        assert.ok((await fs.readFile(a)).equals(aBytes), '원본 HWP 가 바뀌었습니다');
        assert.equal((await tabs(ed)).sessions[0].name, 'ktx.hwpx');
        await sleep(300);
        assert.equal(await ed.page.evaluate(() => document.querySelector('.dg-format-badge')?.textContent), 'HWPX', '바꿔 저장한 문서의 제목 형식 표시가 HWPX 가 아닙니다');
        await clickInDocument(ed, 120);
        await typeText(ed, 'AFTERCONVERT');
        await key(ed, 'Control+KeyS');
        await waitFor(async () => !(await focusedDirty(ed)) || ed.dialogs.length > 0, 30_000, '바꿔 저장한 뒤의 Ctrl+S 가 끝나지 않았습니다');
        assert.deepEqual(ed.dialogs, [], '바꿔 저장한 뒤의 Ctrl+S 가 실패를 알렸습니다');
        assert.equal(await focusedDirty(ed), false);
        assert.deepEqual(desk.writes(), [ax, ax], `바꿔 저장 뒤 Ctrl+S 가 엉뚱한 곳에 썼습니다: ${desk.writes()}`);
        assert.equal((await fs.readFile(ax)).subarray(0, 2).toString('latin1'), 'PK', 'HWPX 자리에 HWPX 가 아닌 것을 썼습니다');
        await closeFocusedClean(ed);
        await openNative(ed, ax);
        await waitFocusedName(ed, 'ktx.hwpx');
        const fpAx = await fingerprint(ed);
        assert.equal(fpAx.sourceFormat, 'hwpx');
        assert.ok(await hasText(ed, 'AFTERCONVERT'));
        const d1 = diffFingerprint(fpA, fpAx).filter((d) => !/^(pages|textLength|textHash)/.test(d));
        assert.deepEqual(d1, [], `HWP→HWPX 에서 구조가 달라졌습니다: ${d1}`);
        await closeFocusedClean(ed);
        // HWPX → HWP
        await openNative(ed, b);
        await waitFocusedName(ed, 'form.hwpx');
        const fpB = await fingerprint(ed);
        desk.nextSave = bh;
        await runCommand(ed, 'file:save-as-hwp');
        await waitModal(ed);
        await clickModal(ed, /^저장$|확인/);
        await waitFor(() => desk.writes().includes(bh), 20_000, 'HWP 로 저장되지 않았습니다');
        await sleep(300);
        await closeFocusedClean(ed);
        await openNative(ed, bh);
        await waitFocusedName(ed, 'form.hwp');
        const fpBh = await fingerprint(ed);
        assert.equal(fpBh.sourceFormat, 'hwp');
        const d2 = diffFingerprint(fpB, fpBh).filter((d) => !d.startsWith('pages'));
        assert.deepEqual(d2, [], `HWPX→HWP 에서 달라졌습니다: ${d2}`);
        await checkHealthy(ed, '형식 바꿔 저장');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '다른 이름으로 저장할 자리로 다른 탭에 열린 파일을 고르면 거절(그 파일을 덮지 않음)',
    async run({ browser, url }) {
      const dir = await tempDir('save-open-target');
      const a = path.join(dir, 'a.hwp');
      const b = path.join(dir, 'b.hwp');
      await fs.copyFile(SHIFT, a);
      await fs.copyFile(KTX, b);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, a);
        await waitFocusedName(ed, 'a.hwp');
        await openNative(ed, b);
        await waitFocusedName(ed, 'b.hwp');
        const aBytes = await fs.readFile(a);
        desk.nextSave = a.toUpperCase(); // 같은 파일(대소문자만 다름)
        await runCommand(ed, 'file:save-as');
        await waitModal(ed);
        await clickModal(ed, /^저장$|확인/);
        await waitFor(() => desk.count('pick_save_file') > 0, 10_000, 'OS 저장 대화상자가 뜨지 않았습니다');
        await sleep(1000);
        assert.ok((await fs.readFile(a)).equals(aBytes), '다른 탭에 열린 a.hwp 를 b 의 내용으로 덮었습니다');
        const t = await tabs(ed);
        assert.deepEqual(t.sessions.map((s) => s.name), ['a.hwp', 'b.hwp'], `탭 이름이 바뀌었습니다: ${t.sessions.map((s) => s.name)}`);
        assert.ok(ed.dialogs.some((d) => /열려 있/.test(d.message)), `거절 이유를 알리지 않았습니다: ${JSON.stringify(ed.dialogs)}`);
        ed.takeConsoleErrors();
        await ed.alive('열린 파일로 다른 이름 저장 거절');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '저장(느린 디스크) 도중 다른 탭으로 바꿔도 저장 결과는 저장한 문서에만 간다',
    async run({ browser, url }) {
      const dir = await tempDir('save-switch');
      const a = path.join(dir, 'a.hwp');
      const b = path.join(dir, 'b.hwp');
      await fs.copyFile(SHIFT, a);
      await fs.copyFile(KTX, b);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, b);
        await waitFocusedName(ed, 'b.hwp');
        await clickInDocument(ed, 120);
        await typeText(ed, 'BEDIT');
        await openNative(ed, a);
        await waitFocusedName(ed, 'a.hwp');
        await clickInDocument(ed, 120);
        await typeText(ed, 'AEDIT');
        let t = await tabs(ed);
        assert.deepEqual(t.sessions.map((s) => [s.name, s.dirty]), [['b.hwp', true], ['a.hwp', true]]);
        desk.delays.save_file = 1500;
        if (process.env.E2E_DEBUG) {
          await ed.page.evaluate(() => {
            window.__dl = [];
            const st = window.__docHub.sessions[1].documentState;
            const orig = st.setDirty.bind(st);
            st.setDirty = (n, r) => { window.__dl.push([n, r, new Error().stack.split('\n').slice(2, 7).join(' | ')]); orig(n, r); };
          });
        }
        await key(ed, 'Control+KeyS'); // a.hwp 저장 시작
        await waitFor(() => desk.count('save_file') > 0, 5000, '저장이 시작되지 않았습니다');
        await clickTab(ed, 0); // 쓰는 동안 b.hwp 로
        await waitFocusedName(ed, 'b.hwp');
        await waitFor(() => desk.writes().length > 0, 10_000, '저장이 끝나지 않았습니다');
        await sleep(800);
        desk.delays.save_file = 0;
        if (process.env.E2E_DEBUG) console.log(JSON.stringify(await ed.page.evaluate(() => window.__dl), null, 1));
        t = await tabs(ed);
        const sa = t.sessions.find((s) => s.handle && s.handle.endsWith('a.hwp') && s.name === 'a.hwp');
        const sb = t.sessions.find((s) => s.id !== sa?.id);
        assert.ok(sa, `a.hwp 탭이 이름·손잡이를 잃었습니다: ${JSON.stringify(t.sessions)}`);
        assert.equal(sa.dirty, false, `a.hwp 를 저장했는데 "저장 안 됨" 입니다: ${JSON.stringify(t.sessions)} writes=${desk.writes()} dialogs=${JSON.stringify(ed.dialogs)} errors=${JSON.stringify(ed.consoleErrors)}`);
        assert.equal(sb.name, 'b.hwp', `b.hwp 탭 이름이 바뀌었습니다: ${sb.name}`);
        assert.equal(sb.dirty, true, '저장하지 않은 b.hwp 가 "저장됨" 이 됐습니다(편집을 잃을 수 있습니다)');
        assert.ok(sb.handle?.endsWith('b.hwp'), `b.hwp 의 저장 자리가 바뀌었습니다: ${sb.handle}`);
        // b 에서 Ctrl+S → b.hwp 에 써야 한다(a.hwp 를 덮으면 안 된다)
        const aSaved = await fs.readFile(a);
        const active = await ed.page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className}`);
        await key(ed, 'Control+KeyS');
        await waitFor(async () => !(await focusedDirty(ed)) || ed.dialogs.length > 0, 20_000, `b 저장이 끝나지 않았습니다(초점: ${active}, 쓰기 ${desk.writes().length}, 부름 ${desk.calls.map((c) => c.cmd).slice(-5)})`);
        assert.deepEqual(ed.dialogs, [], 'b 저장이 실패를 알렸습니다');
        assert.equal(desk.writes().at(-1), b, `b 의 저장이 ${desk.writes().at(-1)} 에 갔습니다`);
        assert.ok((await fs.readFile(a)).equals(aSaved), 'b 를 저장했는데 a.hwp 가 바뀌었습니다');
        await checkHealthy(ed, '저장 도중 탭 전환');
      } finally {
        await shot(ed, 'save-switch-end').catch(() => {});
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
];
