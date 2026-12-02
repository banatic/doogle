// 브라우저(비데스크탑) 모드의 열기·저장: 파일 고르기로 열기 → Ctrl+S
//  - File System Access 가 없는 브라우저: 내려받기(이름 묻기는 새 문서만), 내려받은 파일을 다시 열면 같은 내용
//  - File System Access 가 있는 브라우저: 저장 대화상자(가짜 손잡이)로 고른 파일에 쓰고, 그 뒤 Ctrl+S 는 대화상자 없이 같은 손잡이에
//  - 저장 안 한 문서가 있으면 새로 고침·닫기 때 브라우저 확인(beforeunload)
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { openEditor } from '../lib/harness.mjs';
import { checkHealthy, clickInDocument, clickModal, focusedDirty, hasModal, key, REPO_ROOT, sleep, tabs, tempDir, typeText, waitFor, waitModal, waitTabCount } from './lib.mjs';

const SHIFT = path.join(REPO_ROOT, 'rhwp-studio/public/samples/shift-return.hwp');
const count = (ed, s) => ed.page.evaluate((n) => window.__wasm.searchAllText(n, true, true).length, s);

async function allowDownloads(ed, dir) {
  const cdp = await ed.page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, browserContextId: ed.context.id ?? undefined }).catch(async () => {
    await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
  });
  return cdp;
}

async function waitDownload(dir, name, timeout = 20_000) {
  const file = path.join(dir, name);
  await waitFor(async () => {
    const list = await fs.readdir(dir);
    return list.includes(name) && !list.some((f) => f.endsWith('.crdownload'));
  }, timeout, `${name} 이 내려받아지지 않았습니다(${(await fs.readdir(dir)).join(', ')})`);
  return fs.readFile(file);
}

export const tests = [
  {
    name: '브라우저(File System Access 없음): 연 문서 Ctrl+S → 내려받기 → 다시 열면 같은 내용 · 새 문서는 이름을 묻는다',
    async run({ browser, url }) {
      const dir = await tempDir('browser-dl');
      const ed = await openEditor(browser, url, {
        beforeLoad: (page) => page.evaluateOnNewDocument(() => { delete window.showSaveFilePicker; delete window.showOpenFilePicker; }),
      });
      try {
        await allowDownloads(ed, dir);
        await ed.openDocument(SHIFT);
        await waitTabCount(ed, 1);
        await clickInDocument(ed, 120);
        await typeText(ed, 'BROWSERDL');
        await key(ed, 'Control+KeyS');
        const bytes = await waitDownload(dir, 'shift-return.hwp');
        await waitFor(async () => !(await focusedDirty(ed)), 10_000, '내려받기 뒤에도 "저장 안 됨"');
        assert.equal(bytes.subarray(0, 8).toString('hex'), 'd0cf11e0a1b11ae1', '내려받은 파일이 HWP 가 아닙니다');
        await ed.openDocument(path.join(dir, 'shift-return.hwp'));
        await waitTabCount(ed, 2);
        assert.equal(await count(ed, 'BROWSERDL'), 1, '내려받은 파일을 다시 열었는데 편집이 없습니다');
        // 새 문서: 이름을 묻고 그 이름으로 내려받는다
        await ed.page.evaluate(() => { void window.rhwpStudio.automation.execute('file:new-doc'); });
        await waitTabCount(ed, 3);
        await clickInDocument(ed, 120);
        await typeText(ed, 'NEWDL');
        await key(ed, 'Control+KeyS');
        await waitModal(ed);
        const input = await ed.page.$('.modal-overlay input[type="text"], dialog[open] input[type="text"]');
        assert.ok(input, '새 문서 내려받기에서 이름 입력란이 없습니다');
        await input.click();
        await key(ed, 'Control+KeyA');
        await ed.page.keyboard.press('Backspace');
        await ed.page.keyboard.type('내문서');
        await clickModal(ed, /^저장$|확인/);
        await waitDownload(dir, '내문서.hwp');
        await waitFor(async () => !(await focusedDirty(ed)), 10_000, '새 문서 내려받기 뒤에도 "저장 안 됨"');
        assert.equal((await tabs(ed)).sessions.find((s) => s.name.startsWith('내문서'))?.name, '내문서.hwp', '탭 이름이 내려받은 이름이 아닙니다');
        await checkHealthy(ed, '브라우저 내려받기 저장');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '브라우저(File System Access 있음): 저장 대화상자로 고른 파일에 쓰고, 다음 Ctrl+S 는 대화상자 없이 같은 파일에',
    async run({ browser, url }) {
      const dir = await tempDir('browser-fsa');
      const written = [];
      let pickerCalls = 0;
      const ed = await openEditor(browser, url, {
        beforeLoad: async (page) => {
          await page.exposeFunction('__fsaWrite', async (name, b64) => { written.push(name); await fs.writeFile(path.join(dir, name), Buffer.from(b64, 'base64')); });
          await page.exposeFunction('__fsaPicked', () => { pickerCalls += 1; });
          await page.evaluateOnNewDocument(() => {
            const handle = (name) => ({
              kind: 'file', name,
              getFile: async () => new File([], name),
              createWritable: async () => {
                const parts = [];
                return {
                  write: async (d) => { parts.push(d); },
                  close: async () => {
                    const buf = new Uint8Array(await new Blob(parts).arrayBuffer());
                    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
                    await window.__fsaWrite(name, btoa(s));
                  },
                };
              },
              isSameEntry: async (o) => o?.name === name,
              queryPermission: async () => 'granted',
              requestPermission: async () => 'granted',
            });
            window.showSaveFilePicker = async (opts) => { await window.__fsaPicked(); return handle(opts?.suggestedName ?? 'x.hwp'); };
          });
        },
      });
      try {
        await ed.openDocument(SHIFT);
        await waitTabCount(ed, 1);
        await clickInDocument(ed, 120);
        await typeText(ed, 'FSAONE');
        await key(ed, 'Control+KeyS');
        await waitFor(() => written.length === 1 || ed.dialogs.length > 0, 15_000, '첫 저장이 쓰지 않았습니다');
        assert.deepEqual(ed.dialogs, []);
        await waitFor(async () => !(await focusedDirty(ed)), 10_000, '저장 뒤에도 "저장 안 됨"');
        assert.equal(pickerCalls, 1, '파일 고르기로 연 문서(손잡이 없음)는 첫 저장에 대화상자를 띄워야 합니다');
        await typeText(ed, 'FSATWO');
        await key(ed, 'Control+KeyS');
        await waitFor(() => written.length === 2, 15_000, '두 번째 저장이 쓰지 않았습니다');
        assert.equal(pickerCalls, 1, '이미 고른 자리가 있는데 대화상자가 또 떴습니다');
        assert.deepEqual(written, ['shift-return.hwp', 'shift-return.hwp']);
        await ed.openDocument(path.join(dir, 'shift-return.hwp'));
        await waitTabCount(ed, 2);
        assert.equal(await count(ed, 'FSAONEFSATWO'), 1, '쓴 파일을 다시 열었는데 편집이 없습니다');
        await checkHealthy(ed, '브라우저 FSA 저장');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '브라우저: 저장 안 한 문서가 있으면 새로 고침에 확인(beforeunload), 저장한 뒤에는 묻지 않는다',
    async run({ browser, url }) {
      const ed = await openEditor(browser, url);
      try {
        await ed.openDocument(SHIFT);
        await waitTabCount(ed, 1);
        await clickInDocument(ed, 120);
        await typeText(ed, 'UNLOAD');
        ed.dialogs.length = 0;
        await ed.page.reload({ waitUntil: 'domcontentloaded' });
        await sleep(500);
        assert.ok(ed.dialogs.some((d) => d.type === 'beforeunload'), `저장 안 한 문서인데 떠날 때 확인이 없습니다: ${JSON.stringify(ed.dialogs)}`);
        await ed.page.waitForFunction(() => !!window.rhwpStudio?.plugins?.isLoaded?.('doogle'), { timeout: 120_000 });
        // 깨끗한 문서만 있으면 묻지 않는다
        ed.dialogs.length = 0;
        await sleep(1500);
        if (await hasModal(ed)) await clickModal(ed, '나중에'); // 복구 제안이 뜰 수 있다
        await ed.openDocument(SHIFT);
        await ed.page.reload({ waitUntil: 'domcontentloaded' });
        await sleep(500);
        assert.ok(!ed.dialogs.some((d) => d.type === 'beforeunload'), '깨끗한 문서인데 떠날 때 확인이 떴습니다');
      } finally {
        await ed.close();
      }
    },
  },
];
