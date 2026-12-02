// 열 수 없는 파일: 깨진 파일·0바이트·확장자만 hwp 인 다른 파일·잘린 hwpx·아주 큰 쓰레기 파일 — 알리고, 멈추지 않고,
// 빈 탭을 남기지 않으며, 열려 있던 문서는 그대로. 끌어다 놓아 열기.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  checkHealthy, createDesk, fingerprint, firstPageInk, ms, openDeskEditor, openNative, REPO_ROOT, sleep, tabs, tempDir, toasts, waitFocusedName,
  waitFor, waitTabCount,
} from './lib.mjs';

const S = (p) => path.join(REPO_ROOT, p);

async function closeToasts(ed) {
  await ed.page.evaluate(() => { for (const b of document.querySelectorAll('#rhwp-toast-container button')) b.click(); });
  // 닫히는 동안(사라지는 움직임) 남은 알림을 다음 실패의 알림으로 오인하지 않게 다 없어질 때까지
  await waitFor(async () => (await toasts(ed)).length === 0, 5000, '알림이 닫히지 않았습니다');
}

/** 열기 실패: 알림이 뜨고, 탭 수·초점 문서는 그대로 */
async function expectOpenFailure(ed, file, keepName, timings) {
  const before = await tabs(ed);
  const t0 = performance.now();
  await openNative(ed, file);
  await waitFor(async () => (await toasts(ed)).some((x) => /로드 실패|열지 못했습니다|지원하지 않는|손상/.test(x)) || ed.dialogs.length > 0, 60_000,
    `${path.basename(file)}: 열기에 실패했는데 알림이 없습니다`);
  const elapsed = ms(t0);
  timings.push({ kind: 'open-fail', doc: path.basename(file), ms: elapsed });
  await ed.alive(`열기 실패 ${path.basename(file)}`);
  await waitFor(async () => !(await tabs(ed)).opening, 10_000, '열기 중 상태가 풀리지 않았습니다');
  await sleep(300);
  const after = await tabs(ed);
  assert.equal(after.sessions.length, before.sessions.length, `${path.basename(file)}: 실패했는데 탭 수가 바뀌었습니다`);
  if (keepName) {
    assert.equal(after.sessions.find((s) => s.id === after.focused)?.name, keepName, '실패 뒤 초점 문서가 바뀌었습니다');
    assert.ok(await firstPageInk(ed) > 0.00002, '실패 뒤 열려 있던 문서가 빈 화면이 됐습니다');
  }
  const msg = (await toasts(ed)).join(' | ') || ed.dialogs.map((d) => d.message).join(' | ');
  await closeToasts(ed);
  ed.dialogs.length = 0;
  ed.takeConsoleErrors(); // 실패 기록(console.error)은 이 시험이 일으킨 것이다
  return { msg, elapsed };
}

export const tests = [
  {
    name: '깨진 파일·0바이트·그림을 hwp 로 바꾼 것·잘린 hwpx·40MB 쓰레기 — 알림, 멈춤 없음, 빈 탭 없음',
    async run({ browser, url, log, timings }) {
      const dir = await tempDir('bad');
      const good = path.join(dir, 'good.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/biz_plan.hwp'), good);
      const bad = {
        text: path.join(dir, 'text.hwp'),
        empty: path.join(dir, 'empty.hwp'),
        png: path.join(dir, 'picture.hwp'),
        truncated: path.join(dir, 'truncated.hwpx'),
        truncatedHwp: path.join(dir, 'truncated.hwp'),
        garbage: path.join(dir, 'garbage.hwp'),
        emptyHwpx: path.join(dir, 'empty.hwpx'),
        zipNotHwpx: path.join(dir, 'zip.hwpx'),
      };
      await fs.writeFile(bad.text, Buffer.from('이건 한글 문서가 아닙니다. '.repeat(40)));
      await fs.writeFile(bad.empty, Buffer.alloc(0));
      await fs.writeFile(bad.emptyHwpx, Buffer.alloc(0));
      await fs.writeFile(bad.png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
      const hwpx = await fs.readFile(S('rhwp-studio/public/samples/form-002.hwpx'));
      await fs.writeFile(bad.truncated, hwpx.subarray(0, Math.floor(hwpx.length / 2)));
      const hwp = await fs.readFile(S('rhwp-studio/public/samples/kps-ai.hwp'));
      await fs.writeFile(bad.truncatedHwp, hwp.subarray(0, Math.floor(hwp.length / 3)));
      // 빈 zip(PK 끝 레코드만)
      await fs.writeFile(bad.zipNotHwpx, Buffer.from('504b0506000000000000000000000000000000000000', 'hex'));
      const big = Buffer.alloc(40 * 1024 * 1024);
      for (let i = 0; i < big.length; i += 4096) big.writeUInt32LE((i * 2654435761) >>> 0, i);
      await fs.writeFile(bad.garbage, big);
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        // 문서가 하나도 없을 때
        const r0 = await expectOpenFailure(ed, bad.text, null, timings);
        log('빈 화면에서 깨진 파일:', r0.msg.slice(0, 120));
        assert.equal((await tabs(ed)).sessions.length, 0);
        // 문서를 하나 연 뒤
        await openNative(ed, good);
        await waitFocusedName(ed, 'good.hwp');
        const fp = await fingerprint(ed);
        for (const [kind, file] of Object.entries(bad)) {
          const r = await expectOpenFailure(ed, file, 'good.hwp', timings);
          log(`${kind}: ${r.elapsed}ms ${r.msg.slice(0, 140)}`);
          assert.ok(r.elapsed < 30_000, `${kind}: 실패를 알리는 데 ${r.elapsed}ms`);
        }
        const now = await fingerprint(ed);
        assert.equal(now.textHash, fp.textHash, '열기 실패들 뒤에 열려 있던 문서가 바뀌었습니다');
        // 실패 뒤에도 편집이 된다
        await checkHealthy(ed, '열기 실패 모음 뒤');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
  {
    name: '파일을 끌어다 놓아 열기(문서 없을 때·있을 때), 지원하지 않는 파일 놓기',
    async run({ browser, url }) {
      const ed = await openDeskEditor(browser, url, createDesk());
      const dropFile = async (file, name) => {
        const b64 = (await fs.readFile(file)).toString('base64');
        await ed.page.evaluate(async (data, fileName) => {
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          const target = document.querySelector('#scroll-container');
          const r = target.getBoundingClientRect();
          const dt = new DataTransfer();
          dt.items.add(new File([bytes], fileName));
          const opts = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
          target.dispatchEvent(new DragEvent('dragenter', opts));
          target.dispatchEvent(new DragEvent('dragover', opts));
          target.dispatchEvent(new DragEvent('drop', opts));
        }, b64, name);
      };
      try {
        await dropFile(S('rhwp-studio/public/samples/shift-return.hwp'), 'shift-return.hwp');
        await waitTabCount(ed, 1);
        await waitFocusedName(ed, 'shift-return.hwp');
        await ed.alive('문서 없을 때 놓기');
        await dropFile(S('rhwp-studio/public/samples/form-002.hwpx'), 'form-002.hwpx');
        await waitTabCount(ed, 2);
        await waitFocusedName(ed, 'form-002.hwpx');
        assert.ok(await firstPageInk(ed) > 0.00002);
        await ed.alive('문서 있을 때 놓기');
        // 여러 문서를 한꺼번에 놓으면 모두 연다(한컴 한글처럼)
        const two = await Promise.all([S('rhwp-studio/public/samples/number-bullet.hwp'), S('samples/hml/formatting_table.hml')].map((f) => fs.readFile(f)));
        await ed.page.evaluate(async (datas) => {
          const target = document.querySelector('#scroll-container');
          const r = target.getBoundingClientRect();
          const dt = new DataTransfer();
          dt.items.add(new File([Uint8Array.from(atob(datas[0]), (c) => c.charCodeAt(0))], 'number-bullet.hwp'));
          dt.items.add(new File([Uint8Array.from(atob(datas[1]), (c) => c.charCodeAt(0))], 'formatting_table.hml'));
          const opts = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
          target.dispatchEvent(new DragEvent('dragover', opts));
          target.dispatchEvent(new DragEvent('drop', opts));
        }, two.map((b) => b.toString('base64')));
        try {
          await waitFor(async () => { const t = await tabs(ed); return t.sessions.length === 4 && !t.opening && t.sessions.every((s) => s.ready); }, 30_000, '두 문서를 함께 놓았는데 모두 열리지 않았습니다');
        } catch (error) {
          const t = await tabs(ed);
          throw new Error(`${error.message}: ${JSON.stringify(t.sessions.map((s) => [s.name, s.ready]))} 탭줄 ${JSON.stringify(t.tabEls.map((x) => x.label))} 여는중 ${t.opening} 상태 ${await ed.page.evaluate(() => document.getElementById('sb-message')?.textContent)} 알림 ${(await toasts(ed)).join('|')} 오류 ${JSON.stringify(ed.consoleErrors)}`);
        }
        const dragOver = await ed.page.evaluate(() => [...document.querySelectorAll('.drag-over')].length);
        assert.equal(dragOver, 0, '놓은 뒤에도 끌기 표시가 남았습니다');
        // 지원하지 않는 파일
        const tmp = await tempDir('drop');
        const txt = path.join(tmp, 'memo.txt');
        await fs.writeFile(txt, 'hello');
        await dropFile(txt, 'memo.txt');
        await waitFor(() => ed.dialogs.length > 0 || toasts(ed).then((t) => t.length > 0), 5000, '지원하지 않는 파일을 놓았는데 알림이 없습니다');
        assert.equal((await tabs(ed)).sessions.length, 4);
        ed.dialogs.length = 0;
        await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
        await checkHealthy(ed, '끌어다 놓기');
      } finally {
        await ed.close();
      }
    },
  },
];
