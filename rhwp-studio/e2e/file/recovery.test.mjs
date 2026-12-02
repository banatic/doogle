// 자동 저장·복구: 편집 → (자동 저장) → 새로 고침(비정상 종료 흉내) → 복구 제안 → 복구한 내용이 같음.
// 여러 문서, "나중에"·"삭제", 깨끗하게 닫은 문서는 복구 제안이 없음.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  checkHealthy, clickInDocument, clickModal, clickTab, createDesk, diffFingerprint, fingerprint, focusedDirty, hasModal, key, modalButtons, openDeskEditor,
  openNative, REPO_ROOT, sleep, tabs, tempDir, typeText, waitFocusedName, waitFor, waitModal, waitTabCount,
} from './lib.mjs';
import { countDrafts } from './tabs.test.mjs';

const S = (p) => path.join(REPO_ROOT, p);

/** 새로 고침 — 저장 안 한 문서가 있어 beforeunload 확인이 뜨면 하네스가 받아들인다 */
async function reload(ed) {
  await ed.page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
  await ed.page.waitForFunction(() => !!window.rhwpStudio?.plugins?.isLoaded?.('doogle'), { timeout: 120_000 });
}

function recoveryTitles(ed) {
  return ed.page.evaluate(() => [...document.querySelectorAll('.recovery-draft-title')].map((n) => n.textContent));
}

export const tests = [
  {
    name: '복구 후보가 있는 채로 탐색기에서 파일을 열며 시작 → 그 파일도 열리고 복구도 된다(멈춤 없음)',
    async run({ browser, url }) {
      const dir = await tempDir('recovery-launch');
      const a = path.join(dir, 'draft.hwp');
      const b = path.join(dir, 'launch.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), a);
      await fs.copyFile(S('rhwp-studio/public/samples/number-bullet.hwp'), b);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, a);
        await waitFocusedName(ed, 'draft.hwp');
        await clickInDocument(ed, 150);
        await typeText(ed, 'LAUNCHDRAFT');
        await ed.page.evaluate(() => window.__docHub.focused.autosaveManager.flushNow('e2e'));
        desk.openRequests.push(b); // 다시 시작할 때 탐색기에서 연 파일이 기다린다
        await reload(ed);
        await waitFor(async () => (await hasModal(ed)) || (await tabs(ed)).sessions.length > 0, 30_000, '시작 뒤 아무것도 없습니다');
        await waitModal(ed, 30_000);
        await clickModal(ed, '복구');
        await waitFor(async () => { const t = await tabs(ed); return t.sessions.length === 2 && !t.opening && t.sessions.every((s) => s.ready); }, 60_000,
          '탐색기에서 연 파일과 복구본이 모두 열리지 않았습니다');
        const names = (await tabs(ed)).sessions.map((s) => s.name);
        assert.ok(names.includes('launch.hwp'), `탐색기에서 연 파일이 없습니다: ${names}`);
        assert.ok(names.some((n) => /복구/.test(n)), `복구본이 없습니다: ${names}`);
        await checkHealthy(ed, '복구 + 시작 열기', [/autosave/i]);
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '편집 → 자동 저장(쉬면 저장) → 새로 고침 → 복구 제안 → 복구한 문서가 편집한 그대로',
    async run({ browser, url }) {
      const dir = await tempDir('recovery');
      const file = path.join(dir, 'biz.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/biz_plan.hwp'), file);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, file);
        await waitFocusedName(ed, 'biz.hwp');
        await clickInDocument(ed, 150);
        await typeText(ed, 'RECOVERME 복구');
        await ed.page.keyboard.press('Enter');
        await typeText(ed, '둘째줄');
        const edited = await fingerprint(ed);
        // 기본 설정: 편집을 멈추고 10초 쉬면 임시본을 남긴다
        await waitFor(async () => (await countDrafts(ed)) > 0, 30_000, '쉬었는데 자동 저장 임시본이 생기지 않았습니다');
        await reload(ed);
        await waitModal(ed, 30_000);
        const titles = await recoveryTitles(ed);
        assert.deepEqual(titles, ['biz.hwp'], `복구 후보가 맞지 않습니다: ${titles}`);
        await clickModal(ed, '복구');
        await waitTabCount(ed, 1, 60_000);
        const t = await tabs(ed);
        const restored = await fingerprint(ed);
        assert.deepEqual(diffFingerprint(edited, restored).filter((d) => !d.startsWith('pages')), [], '복구한 문서가 편집한 것과 다릅니다');
        assert.ok(await ed.page.evaluate(() => window.__wasm.searchAllText('RECOVERME 복구', true, true).length === 1));
        assert.equal(t.sessions[0].dirty, true, '복구한 문서는 "저장 안 됨" 이어야 합니다(원본에 저장하지 않았다)');
        assert.match(t.sessions[0].name, /복구/, `복구본 이름이 아닙니다: ${t.sessions[0].name}`);
        assert.equal(await countDrafts(ed), 0, '복구한 임시본이 지워지지 않았습니다');
        // 복구본을 저장하면 원본을 덮지 않고 어디에 둘지 묻는다
        const target = path.join(dir, 'biz-복구.hwp');
        desk.nextSave = target;
        const original = await fs.readFile(file);
        await key(ed, 'Control+KeyS');
        await waitFor(async () => desk.count('pick_save_file') > 0 || (await hasModal(ed)), 10_000, '복구본 저장이 시작되지 않았습니다');
        if (await hasModal(ed)) await clickModal(ed, /^저장$|확인/);
        await waitFor(async () => !(await focusedDirty(ed)), 20_000, '복구본 저장이 끝나지 않았습니다');
        assert.ok((await fs.readFile(file)).equals(original), '복구본 저장이 원본을 덮었습니다');
        assert.ok((await fs.stat(target)).size > 1000);
        await checkHealthy(ed, '복구', [/파일 로드|autosave/i]);
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '여러 문서 복구 후보 · "나중에"는 남기고 · "삭제"는 지운다 · 깨끗이 저장한 문서는 후보가 아니다',
    async run({ browser, url }) {
      const dir = await tempDir('recovery-multi');
      const a = path.join(dir, 'a.hwp');
      const b = path.join(dir, 'b.hwpx');
      const c = path.join(dir, 'c.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), a);
      await fs.copyFile(S('rhwp-studio/public/samples/form-002.hwpx'), b);
      await fs.copyFile(S('rhwp-studio/public/samples/number-bullet.hwp'), c);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        for (const [i, f] of [a, b, c].entries()) {
          await openNative(ed, f);
          await waitTabCount(ed, i + 1);
          await clickInDocument(ed, 150);
          await typeText(ed, `MULTI${i}`);
        }
        // c 는 저장한다 → 후보가 아니어야 한다
        await key(ed, 'Control+KeyS');
        await waitFor(async () => !(await focusedDirty(ed)), 20_000, 'c 저장이 끝나지 않았습니다');
        // 쉬면 생기는 임시본을 지금 만든다 — 자동 저장은 손댄(저장 안 한) 문서에만 돈다
        await ed.page.evaluate(() => Promise.all(window.__docHub.sessions.filter((s) => s.documentState.isDirty()).map((s) => s.autosaveManager.flushNow('e2e'))));
        await sleep(500);
        assert.equal(await countDrafts(ed), 2, `임시본 수가 맞지 않습니다(저장한 c 는 없어야 한다)`);
        await reload(ed);
        await waitModal(ed, 30_000);
        assert.deepEqual((await recoveryTitles(ed)).sort(), ['a.hwp', 'b.hwpx']);
        await clickModal(ed, '나중에');
        await sleep(500);
        assert.equal((await tabs(ed)).sessions.length, 0);
        assert.equal(await countDrafts(ed), 2, '"나중에"를 골랐는데 임시본이 지워졌습니다');
        await reload(ed);
        await waitModal(ed, 30_000);
        await clickModal(ed, '삭제');
        await sleep(800);
        assert.equal(await countDrafts(ed), 0, '"삭제"를 골랐는데 임시본이 남았습니다');
        await reload(ed);
        await sleep(2500);
        assert.equal(await hasModal(ed), false, '임시본을 지웠는데 복구 제안이 또 떴습니다');
        await checkHealthy(ed, '여러 문서 복구');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '복구 후보 둘 중 하나를 복구해도 다른 하나의 임시본은 남는다(잃지 않는다)',
    async run({ browser, url, log }) {
      const dir = await tempDir('recovery-two');
      const a = path.join(dir, 'a.hwp');
      const b = path.join(dir, 'b.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), a);
      await fs.copyFile(S('rhwp-studio/public/samples/number-bullet.hwp'), b);
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        for (const [i, f] of [a, b].entries()) {
          await openNative(ed, f);
          await waitTabCount(ed, i + 1);
          await clickInDocument(ed, 150);
          await typeText(ed, `TWO${i}`);
        }
        await ed.page.evaluate(() => Promise.all(window.__docHub.sessions.map((s) => s.autosaveManager.flushNow('e2e'))));
        await sleep(300);
        await reload(ed);
        await waitModal(ed, 30_000);
        await clickModal(ed, '복구');
        await waitTabCount(ed, 1, 60_000);
        await sleep(1500);
        // 남은 후보는 지금은 다음 실행 때 다시 제안된다(이어서 제안할지는 설계 판단 — FINDINGS 참고)
        const left = await countDrafts(ed);
        log(`남은 임시본 ${left}, 이어서 제안 ${await hasModal(ed)}`);
        assert.equal(left, 1, `하나를 복구했는데 다른 임시본이 사라졌습니다(남은 수 ${left})`);
        await reload(ed);
        await waitModal(ed, 30_000);
        assert.equal((await recoveryTitles(ed)).length, 1, '다시 시작했는데 남은 후보가 제안되지 않았습니다');
        await checkHealthy(ed, '둘 중 하나 복구', [/autosave/i]);
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
];
