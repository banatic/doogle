// 문서 탭: 여러 문서 열기, 탭마다 따로인 편집·되돌리기·스크롤, 전환 직후 타자, 빠른 연속 전환, 같은 파일 두 번 열기,
// 탭 닫기(저장 안 한 문서 확인의 세 갈래), 창 닫기 가드.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  checkHealthy, clickInDocument, clickModal, clickTab, clickTabClose, createDesk, fingerprint, hasModal, key, modalButtons, openDeskEditor, openNative,
  REPO_ROOT, shot, sleep, tabs, tempDir, typeText, waitFocusedName, waitFor, waitModal, waitTabCount,
} from './lib.mjs';

const S = (p) => path.join(REPO_ROOT, p);
const DOCS = [
  S('rhwp-studio/public/samples/shift-return.hwp'),
  S('rhwp-studio/public/samples/kps-ai.hwp'),
  S('rhwp-studio/public/samples/form-002.hwpx'),
  S('rhwp-studio/public/samples/number-bullet.hwp'),
  S('samples/hml/formatting_table.hml'),
  S('rhwp-studio/public/samples/biz_plan.hwp'),
];

/** 문서별(세션별) 글 찾기 — 표 칸 포함 */
function countIn(ed, sessionIndex, needle) {
  return ed.page.evaluate((i, n) => window.__docHub.sessions[i].wasm.searchAllText(n, true, true).length, sessionIndex, needle);
}

/** 자동 저장 임시본 수(IndexedDB rhwpStudioAutosave) */
export function countDrafts(ed) {
  return ed.page.evaluate(async () => {
    const req = indexedDB.open('rhwpStudioAutosave');
    const db = await new Promise((r, j) => { req.onsuccess = () => r(req.result); req.onerror = () => j(req.error); });
    try {
      const names = [...db.objectStoreNames];
      if (!names.length) return 0;
      let total = 0;
      for (const name of names) {
        const c = db.transaction(name, 'readonly').objectStore(name).count();
        total += await new Promise((r) => { c.onsuccess = () => r(c.result); c.onerror = () => r(0); });
      }
      return total;
    } finally { db.close(); }
  });
}

async function copyDocs(dir) {
  const out = [];
  for (const f of DOCS) {
    const to = path.join(dir, path.basename(f));
    await fs.copyFile(f, to);
    out.push(to);
  }
  return out;
}

async function openAll(ed, files) {
  for (const [i, f] of files.entries()) {
    await openNative(ed, f);
    await waitTabCount(ed, i + 1);
    await waitFocusedName(ed, path.basename(f));
    await ed.alive(`열기 ${path.basename(f)}`);
  }
}

/** 탭 줄의 선택 표시·제목·초점 문서가 서로 맞는가 */
async function assertTabsConsistent(ed, label) {
  const t = await tabs(ed);
  const f = t.sessions.find((s) => s.id === t.focused);
  const sel = t.tabEls.filter((x) => x.selected);
  assert.equal(sel.length, 1, `${label}: 선택된 탭이 ${sel.length}개`);
  assert.equal(sel[0].label, f.name, `${label}: 선택 탭(${sel[0].label})과 초점 문서(${f.name})가 다릅니다`);
  assert.ok(t.title.includes(f.name.replace(/\.(hwpx|hwp|hml)$/i, '')), `${label}: 창 제목(${t.title})이 초점 문서(${f.name})가 아닙니다`);
  const scrollOk = await ed.page.evaluate(() => {
    const sc = document.querySelectorAll('#scroll-container');
    return sc.length === 1 && sc[0] === window.__docHub.focused.frame.container;
  });
  assert.ok(scrollOk, `${label}: #scroll-container 가 초점 문서의 것이 아닙니다`);
}

export const tests = [
  {
    name: '6개 문서 열기 → 탭마다 편집·되돌리기·스크롤이 따로, 편집이 다른 문서로 새지 않음',
    async run({ browser, url, log }) {
      const dir = await tempDir('tabs');
      const files = await copyDocs(dir);
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        await openAll(ed, files);
        const t = await tabs(ed);
        assert.equal(t.sessions.length, 6);
        assert.deepEqual(t.tabEls.map((x) => x.label), files.map((f) => path.basename(f)));
        await assertTabsConsistent(ed, '6개 연 뒤');
        const fps = [];
        for (let i = 0; i < 6; i++) {
          await clickTab(ed, i);
          await waitFocusedName(ed, path.basename(files[i]));
          fps.push(await fingerprint(ed));
        }
        // 탭 0 과 탭 3 에 서로 다른 글을 친다
        await clickTab(ed, 0);
        await waitFocusedName(ed, 'shift-return.hwp');
        await clickInDocument(ed, 120);
        await typeText(ed, 'TABZERO');
        await clickTab(ed, 3);
        await waitFocusedName(ed, 'number-bullet.hwp');
        await clickInDocument(ed, 120);
        await typeText(ed, 'TABTHREE');
        assert.equal(await countIn(ed, 0, 'TABZERO'), 1);
        assert.equal(await countIn(ed, 3, 'TABTHREE'), 1);
        for (let i = 0; i < 6; i++) {
          if (i !== 0) assert.equal(await countIn(ed, i, 'TABZERO'), 0, `탭 ${i} 에 탭 0 의 글이 샜습니다`);
          if (i !== 3) assert.equal(await countIn(ed, i, 'TABTHREE'), 0, `탭 ${i} 에 탭 3 의 글이 샜습니다`);
        }
        let tt = await tabs(ed);
        assert.deepEqual(tt.sessions.map((s) => s.dirty), [true, false, false, true, false, false], '저장 안 함 표시가 엉뚱한 탭에 있습니다');
        assert.deepEqual(tt.tabEls.map((s) => s.dirty), [true, false, false, true, false, false], '탭 점 표시가 맞지 않습니다');
        // 탭 0 으로 돌아가 이어서 친다 — 캐럿이 그 문서의 자리(TABZERO 바로 뒤)에 남아 있어야 한다
        await clickTab(ed, 0);
        await waitFocusedName(ed, 'shift-return.hwp');
        await typeText(ed, 'X');
        assert.equal(await countIn(ed, 0, 'TABZEROX'), 1, '탭을 오가니 캐럿 자리가 바뀌었습니다');
        // 되돌리기는 그 문서의 것만: 탭 0 에서 Ctrl+Z 를 여러 번 → 탭 0 글은 사라지고 탭 3 글은 그대로
        for (let k = 0; k < 12; k++) await key(ed, 'Control+KeyZ');
        await sleep(300);
        assert.equal(await countIn(ed, 0, 'TABZERO'), 0, '탭 0 의 되돌리기가 먹지 않았습니다');
        assert.equal(await countIn(ed, 3, 'TABTHREE'), 1, '탭 0 에서 되돌리기를 했는데 탭 3 글이 사라졌습니다');
        // 다시 하기도 그 문서만
        for (let k = 0; k < 12; k++) await key(ed, 'Control+KeyY');
        await sleep(300);
        assert.equal(await countIn(ed, 0, 'TABZEROX'), 1, '다시 하기로 탭 0 글이 돌아오지 않았습니다');
        // 탭 3 의 되돌리기 기록은 그대로
        await clickTab(ed, 3);
        await waitFocusedName(ed, 'number-bullet.hwp');
        for (let k = 0; k < 10; k++) await key(ed, 'Control+KeyZ');
        await sleep(300);
        assert.equal(await countIn(ed, 3, 'TABTHREE'), 0, '탭 3 의 되돌리기 기록이 없어졌습니다');
        assert.equal(await countIn(ed, 0, 'TABZEROX'), 1);
        // 스크롤: 큰 문서(kps-ai) 를 아래로 내린 뒤 다른 탭을 다녀와도 그 자리
        await clickTab(ed, 1);
        await waitFocusedName(ed, 'kps-ai.hwp');
        const box = await ed.page.evaluate(() => { const r = document.querySelector('#scroll-container').getBoundingClientRect(); return { x: r.x + r.width / 3, y: r.y + r.height / 2 }; });
        await ed.page.mouse.move(box.x, box.y);
        for (let k = 0; k < 15; k++) { await ed.page.mouse.wheel({ deltaY: 600 }); await sleep(30); }
        await sleep(600);
        const scrolled = await ed.page.evaluate(() => document.querySelector('#scroll-container').scrollTop);
        assert.ok(scrolled > 3000, `스크롤이 내려가지 않았습니다(${scrolled})`);
        await clickTab(ed, 4);
        await waitFocusedName(ed, 'formatting_table.hml');
        await clickTab(ed, 1);
        await waitFocusedName(ed, 'kps-ai.hwp');
        await sleep(300);
        const back = await ed.page.evaluate(() => document.querySelector('#scroll-container').scrollTop);
        assert.ok(Math.abs(back - scrolled) < 5, `탭을 다녀오니 스크롤이 바뀌었습니다 ${scrolled} → ${back}`);
        // 쪽이 실제로 그려져 있는가(빈 화면 아님)
        const visibleCanvases = await ed.page.evaluate(() => [...document.querySelectorAll('#scroll-container canvas')].filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).length);
        assert.ok(visibleCanvases > 0, '돌아온 탭에 보이는 쪽이 없습니다');
        // 다른 문서의 구조는 그대로
        for (const i of [2, 4, 5]) {
          await clickTab(ed, i);
          await waitFocusedName(ed, path.basename(files[i]));
          const now = await fingerprint(ed);
          assert.equal(now.textHash, fps[i].textHash, `손대지 않은 탭 ${i} 의 글이 바뀌었습니다`);
          assert.equal(now.paragraphs, fps[i].paragraphs);
        }
        await assertTabsConsistent(ed, '편집 뒤');
        tt = await tabs(ed);
        log(JSON.stringify(tt.tabEls));
        await checkHealthy(ed, '6개 탭 편집');
      } finally {
        await shot(ed, 'tabs-6').catch(() => {});
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '탭 전환 직후 바로 타자 · 빠른 연속 전환(Ctrl+Tab·마우스) 뒤 상태가 맞음',
    async run({ browser, url }) {
      const dir = await tempDir('tabs-fast');
      const files = (await copyDocs(dir)).slice(0, 5);
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        await openAll(ed, files);
        // 마우스로 탭을 누르고 기다리지 않고 바로 친다
        await clickTab(ed, 0);
        await typeText(ed, 'QUICKA');
        await clickTab(ed, 3);
        await typeText(ed, 'QUICKB');
        await sleep(300);
        assert.equal(await countIn(ed, 0, 'QUICKA'), 1, '탭을 누른 직후 친 글이 그 문서에 들어가지 않았습니다');
        assert.equal(await countIn(ed, 3, 'QUICKB'), 1, '두 번째 탭에 친 글이 들어가지 않았습니다');
        for (const i of [1, 2, 4]) {
          assert.equal(await countIn(ed, i, 'QUICK'), 0, `탭 ${i} 에 글이 샜습니다`);
        }
        // Ctrl+Tab 으로 빠르게 23번(5개 탭 → 3 + 23 = 26 → 1)
        for (let k = 0; k < 23; k++) await key(ed, 'Control+Tab');
        await ed.alive('Ctrl+Tab 23번');
        await sleep(300);
        await assertTabsConsistent(ed, 'Ctrl+Tab 연타 뒤');
        const t = await tabs(ed);
        assert.equal(t.sessions.findIndex((s) => s.id === t.focused), (3 + 23) % 5, 'Ctrl+Tab 뒤 초점 탭이 예상과 다릅니다');
        await typeText(ed, 'AFTERCYCLE');
        await sleep(200);
        assert.equal(await countIn(ed, (3 + 23) % 5, 'AFTERCYCLE'), 1, 'Ctrl+Tab 뒤 친 글이 초점 문서에 없습니다');
        // 마우스로 빠르게 탭을 이리저리 30번
        for (let k = 0; k < 30; k++) await clickTab(ed, (k * 3) % 5);
        await ed.alive('탭 30번 연속 누르기');
        await sleep(300);
        await assertTabsConsistent(ed, '마우스 연타 뒤');
        // Ctrl+PageDown/PageUp
        await key(ed, 'Control+PageDown');
        await key(ed, 'Control+PageUp');
        await assertTabsConsistent(ed, 'Ctrl+PageDown/Up 뒤');
        await checkHealthy(ed, '빠른 전환');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '같은 파일을 두 번 열면 새 탭 없이 그 탭으로 간다(경로 대소문자·구분자 달라도)',
    async run({ browser, url }) {
      const dir = await tempDir('tabs-same');
      const files = (await copyDocs(dir)).slice(0, 2);
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        await openAll(ed, files);
        await clickInDocument(ed, 120);
        await typeText(ed, 'KEEPME');
        await openNative(ed, files[0]);
        await waitFocusedName(ed, path.basename(files[0]));
        await sleep(500);
        assert.equal((await tabs(ed)).sessions.length, 2, '같은 파일인데 탭이 늘었습니다');
        // 경로 모양만 다른 같은 파일
        await openNative(ed, files[1].toUpperCase().replace(/\\/g, '/'));
        await sleep(1500);
        const t = await tabs(ed);
        assert.equal(t.sessions.length, 2, `대소문자만 다른 같은 파일인데 탭이 늘었습니다: ${t.sessions.map((s) => s.name)}`);
        assert.equal(t.sessions.find((s) => s.id === t.focused).name, path.basename(files[1]));
        assert.equal(await countIn(ed, 1, 'KEEPME'), 1, '다시 열기가 편집 중인 문서를 덮었습니다');
        await checkHealthy(ed, '같은 파일 두 번 열기');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '저장 안 한 탭 닫기: 취소 → 그대로 / 저장 안 함 → 닫힘·파일 그대로 / 저장 → 파일에 쓰고 닫힘',
    async run({ browser, url }) {
      const dir = await tempDir('tabs-close');
      const files = (await copyDocs(dir)).slice(0, 4);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openAll(ed, files);
        const originals = await Promise.all(files.map((f) => fs.readFile(f)));
        // 탭 1 과 탭 2 를 더럽힌다
        for (const i of [1, 2]) {
          await clickTab(ed, i);
          await waitFocusedName(ed, path.basename(files[i]));
          await clickInDocument(ed, 150);
          await typeText(ed, `CLOSE${i}`);
        }
        // 초점이 아닌 탭(1)의 닫기 단추 → 묻는다 → 취소
        await clickTabClose(ed, 1);
        let buttons = await waitModal(ed);
        assert.ok(buttons.includes('취소') && buttons.some((b) => /저장 안 함/.test(b)) && buttons.includes('저장'), `확인 창 단추: ${buttons}`);
        const askedName = await ed.page.evaluate(() => document.querySelector('.modal-overlay, dialog[open]')?.textContent ?? '');
        assert.ok(askedName.includes(path.basename(files[1])), `확인 창이 닫으려는 문서(${path.basename(files[1])})를 말하지 않습니다: ${askedName.slice(0, 120)}`);
        await clickModal(ed, '취소');
        assert.equal((await tabs(ed)).sessions.length, 4, '취소했는데 탭이 닫혔습니다');
        assert.equal(await countIn(ed, 1, 'CLOSE1'), 1);
        await ed.alive('닫기 취소');
        // 같은 탭 → 저장 안 함
        await clickTabClose(ed, 1);
        await waitModal(ed);
        await clickModal(ed, /저장 안 함/);
        await waitTabCount(ed, 3);
        assert.ok((await fs.readFile(files[1])).equals(originals[1]), '저장 안 함인데 파일이 바뀌었습니다');
        assert.ok(!(await tabs(ed)).sessions.some((s) => s.name === path.basename(files[1])));
        // 탭 2(이제 index 1) → 저장
        const t = await tabs(ed);
        const idx = t.sessions.findIndex((s) => s.name === path.basename(files[2]));
        await clickTabClose(ed, idx);
        await waitModal(ed);
        await clickModal(ed, '저장');
        await waitTabCount(ed, 2, 30_000);
        assert.ok(!(await fs.readFile(files[2])).equals(originals[2]), '저장을 골랐는데 파일이 그대로입니다');
        // 저장한 파일을 다시 열면 편집이 있다
        await openNative(ed, files[2]);
        await waitFocusedName(ed, path.basename(files[2]));
        const k = (await tabs(ed)).sessions.findIndex((s) => s.name === path.basename(files[2]));
        assert.equal(await countIn(ed, k, 'CLOSE2'), 1, '닫으며 저장한 파일에 편집이 없습니다');
        // 깨끗한 탭은 묻지 않고 닫힌다 (가운데 단추)
        const n = (await tabs(ed)).sessions.length;
        const tabBox = await ed.page.evaluate(() => { const r = document.querySelectorAll('.dg-doctab')[0].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
        await ed.page.mouse.click(tabBox.x, tabBox.y, { button: 'middle' });
        await waitTabCount(ed, n - 1, 10_000);
        assert.equal(await hasModal(ed), false);
        await checkHealthy(ed, '탭 닫기 세 갈래');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '창 닫기 가드: 저장 안 한 탭마다 묻고, 취소하면 창이 닫히지 않으며, 모두 정하면 닫힌다',
    async run({ browser, url }) {
      const dir = await tempDir('tabs-window');
      const files = (await copyDocs(dir)).slice(0, 3);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openAll(ed, files);
        for (const i of [0, 2]) {
          await clickTab(ed, i);
          await waitFocusedName(ed, path.basename(files[i]));
          await clickInDocument(ed, 150);
          await typeText(ed, `WIN${i}`);
        }
        await clickTab(ed, 1); // 깨끗한 탭에서 닫기
        await waitFocusedName(ed, path.basename(files[1]));
        const closeRequest = () => ed.page.evaluate(() => window.__deskEmit('doogle://close-requested', null));
        await closeRequest();
        await waitModal(ed);
        await clickModal(ed, '취소');
        await sleep(500);
        assert.equal(desk.closeConfirmed, 0, '취소했는데 창이 닫혔습니다');
        assert.equal((await tabs(ed)).sessions.length, 3);
        await ed.alive('창 닫기 취소');
        // 자동 저장 임시본을 지금 만든다(보통은 10초 쉬면 생긴다) — 닫은 뒤 지워졌는지 보려고
        await ed.page.evaluate(() => Promise.all(window.__docHub.sessions.filter((s) => s.documentState.isDirty()).map((s) => s.autosaveManager.flushNow('e2e'))));
        assert.equal(await countDrafts(ed), 2, '저장 안 한 두 문서의 자동 저장 임시본이 없습니다');
        // 다시: 첫 문서는 저장 안 함, 둘째는 저장 안 함 → 닫힘
        await closeRequest();
        await waitModal(ed);
        await clickModal(ed, /저장 안 함/);
        await waitModal(ed);
        await clickModal(ed, /저장 안 함/);
        await waitFor(() => desk.closeConfirmed > 0, 10_000, '모두 정했는데 창이 닫히지 않았습니다');
        // 자동 저장 임시본이 남지 않아야 다음 실행 때 엉뚱한 복구 안내가 없다
        await sleep(500);
        const drafts = await countDrafts(ed);
        assert.equal(drafts, 0, `창을 닫았는데 자동 저장 임시본이 ${drafts}개 남았습니다`);
        await checkHealthy(ed, '창 닫기 가드');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
];
