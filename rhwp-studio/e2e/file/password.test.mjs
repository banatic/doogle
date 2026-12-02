// 암호 문서(한글 2024 산출물, tests/fixtures/hwp_password): 맞는 암호 / 틀린 암호 → 다시 묻기 / 취소,
// 한글 암호(pw한글)·그림, 암호 문서 저장 → 다시 열면 암호를 묻는다.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  checkHealthy, clickInDocument, clickModal, createDesk, firstPageInk, fingerprint, focusedDirty, hasModal, key, openDeskEditor, openNative, PASSWORD_DOCS,
  sleep, tabs, tempDir, toasts, typeText, waitFocusedName, waitFor, waitModal, waitTabCount,
} from './lib.mjs';

async function typePassword(ed, value, selector = '#hwp-password-input') {
  await ed.page.waitForSelector(selector, { visible: true, timeout: 15_000 });
  await ed.page.click(selector);
  await ed.page.keyboard.type(value);
}

export const tests = [
  {
    name: '암호 문서: 취소 → 탭 없음 / 틀린 암호 → 다시 묻기 / 맞는 암호 → 열림',
    async run({ browser, url, log }) {
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        // 취소
        await openNative(ed, PASSWORD_DOCS.abc123);
        await waitModal(ed);
        await clickModal(ed, '취소');
        await waitFor(async () => !(await tabs(ed)).opening, 10_000, '취소 뒤에도 여는 중입니다');
        await sleep(400);
        assert.equal((await tabs(ed)).sessions.length, 0, '암호 입력을 취소했는데 탭이 남았습니다');
        assert.deepEqual((await toasts(ed)).filter((t) => /실패/.test(t)), [], '취소했는데 실패 알림이 떴습니다');
        await checkHealthy(ed, '암호 취소');
        // 틀린 암호 → 다시 묻는다(오류 문구) → 맞는 암호
        await openNative(ed, PASSWORD_DOCS.abc123);
        await typePassword(ed, 'wrong-pw');
        await ed.page.keyboard.press('Enter');
        await ed.page.waitForSelector('#hwp-password-error', { visible: true, timeout: 15_000 });
        const errText = await ed.page.$eval('#hwp-password-error', (n) => n.textContent);
        log('틀린 암호 안내:', errText);
        assert.equal((await tabs(ed)).sessions.length, 1, '암호를 묻는 동안 여는 탭은 하나여야 합니다');
        await typePassword(ed, 'abc123');
        await ed.page.keyboard.press('Enter');
        await waitFocusedName(ed, 'hangul2024_abc123.hwp');
        assert.equal(await hasModal(ed), false);
        const fp = await fingerprint(ed);
        assert.ok(fp.pages > 0);
        assert.ok(await ed.page.evaluate(() => window.__wasm.searchAllText('hello', false, true).length > 0), '암호 문서의 글이 보이지 않습니다');
        assert.ok(await firstPageInk(ed) > 0.00002, '암호 문서 첫 쪽이 빈 화면');
        await checkHealthy(ed, '암호 문서 열기', [/암호|password/i]);
        // 한글 암호 + 그림
        await openNative(ed, PASSWORD_DOCS.korean);
        await page_typeKorean(ed, 'pw한글');
        await waitFocusedName(ed, 'hangul2024_image_korean.hwp');
        const fk = await fingerprint(ed);
        log('한글 암호 문서 개체:', JSON.stringify(fk.controls));
        assert.ok(Object.keys(fk.controls).some((k) => /gso|pic/.test(k)), '그림이 든 암호 문서에 그림 개체가 없습니다');
        await checkHealthy(ed, '한글 암호 문서 열기', [/암호|password/i]);
      } finally {
        await ed.close();
      }
    },
  },
  {
    name: '암호 문서 편집 → Ctrl+S(암호 다시 묻기) → 다시 열면 암호를 묻고 편집이 있다',
    async run({ browser, url }) {
      const dir = await tempDir('pw-save');
      const file = path.join(dir, 'secret.hwp');
      await fs.copyFile(PASSWORD_DOCS.abc123, file);
      const desk = createDesk();
      const ed = await openDeskEditor(browser, url, desk);
      try {
        await openNative(ed, file);
        await typePassword(ed, 'abc123');
        await ed.page.keyboard.press('Enter');
        await waitFocusedName(ed, 'secret.hwp');
        await clickInDocument(ed, 150);
        await typeText(ed, 'PWEDIT');
        await key(ed, 'Control+KeyS');
        // 저장 암호(5자 이상, 확인 입력)
        await typePassword(ed, 'abc123', '#hwp-save-password-input');
        await ed.page.click('#hwp-save-password-confirmation');
        await ed.page.keyboard.type('abc123');
        await ed.page.keyboard.press('Enter');
        await waitFor(async () => !(await focusedDirty(ed)) || ed.dialogs.length > 0, 20_000, '암호 문서 저장이 끝나지 않았습니다');
        assert.deepEqual(ed.dialogs, [], '암호 문서 저장이 실패했습니다');
        assert.deepEqual(desk.writes(), [file]);
        await key(ed, 'Control+KeyW');
        await waitTabCount(ed, 0);
        await openNative(ed, file);
        await waitModal(ed);
        assert.ok(await ed.page.$('#hwp-password-input'), '저장한 암호 문서를 다시 여는데 암호를 묻지 않습니다');
        await typePassword(ed, 'abc123');
        await ed.page.keyboard.press('Enter');
        await waitFocusedName(ed, 'secret.hwp');
        assert.ok(await ed.page.evaluate(() => window.__wasm.searchAllText('PWEDIT', true, true).length === 1), '저장한 암호 문서에 편집이 없습니다');
        await checkHealthy(ed, '암호 문서 저장 왕복', [/암호|password/i]);
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '암호 문서의 자동 저장 임시본은 암호로 잠기고, 복구할 때 암호를 묻는다',
    async run({ browser, url }) {
      const dir = await tempDir('pw-recover');
      const file = path.join(dir, 'locked.hwp');
      await fs.copyFile(PASSWORD_DOCS.abc123, file);
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        await openNative(ed, file);
        await typePassword(ed, 'abc123');
        await ed.page.keyboard.press('Enter');
        await waitFocusedName(ed, 'locked.hwp');
        await clickInDocument(ed, 150);
        await typeText(ed, 'PWDRAFT');
        await ed.page.evaluate(() => window.__docHub.focused.autosaveManager.flushNow('e2e'));
        // 임시본이 평문이 아닌가
        const plain = await ed.page.evaluate(async () => {
          const req = indexedDB.open('rhwpStudioAutosave');
          const db = await new Promise((r) => { req.onsuccess = () => r(req.result); });
          const names = [...db.objectStoreNames];
          const all = await new Promise((r) => { const q = db.transaction(names[0]).objectStore(names[0]).getAll(); q.onsuccess = () => r(q.result); });
          db.close();
          return all.map((d) => ({ protection: !!d.protection, bytes: d.data?.byteLength ?? 0 }));
        });
        assert.equal(plain.length, 1, `임시본 수: ${JSON.stringify(plain)}`);
        assert.equal(plain[0].protection, true, '암호 문서의 임시본이 평문으로 저장됐습니다');
        await ed.page.reload({ waitUntil: 'domcontentloaded' });
        await ed.page.waitForFunction(() => !!window.rhwpStudio?.plugins?.isLoaded?.('doogle'), { timeout: 120_000 });
        await waitModal(ed, 30_000);
        await clickModal(ed, '복구');
        await typePassword(ed, 'abc123');
        await ed.page.keyboard.press('Enter');
        await waitTabCount(ed, 1, 60_000);
        assert.ok(await ed.page.evaluate(() => window.__wasm.searchAllText('PWDRAFT', true, true).length === 1), '복구한 암호 문서에 편집이 없습니다');
        await checkHealthy(ed, '암호 문서 복구', [/암호|password|autosave/i]);
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
];

/** 한글 암호 입력 — 조합 없이 글자를 바로 넣는다(CDP insertText) */
async function page_typeKorean(ed, value) {
  await ed.page.waitForSelector('#hwp-password-input', { visible: true, timeout: 15_000 });
  await ed.page.click('#hwp-password-input');
  const cdp = await ed.page.createCDPSession();
  await cdp.send('Input.insertText', { text: value });
  await cdp.detach();
  await ed.page.keyboard.press('Enter');
}
