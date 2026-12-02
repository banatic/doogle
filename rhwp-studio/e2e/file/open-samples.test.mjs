// 견본 문서 전부를 데스크탑 "열기"로 하나씩 연다 — 멈춤·오류 없음, 쪽 수 > 0, 첫 쪽이 빈 화면이 아님, 여는 시간.
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  checkHealthy, clickTabClose, createDesk, firstPageInk, fingerprint, key, ms, openDeskEditor, openNative, SAMPLES, shot, tabs, toasts, waitFor, waitTabCount,
} from './lib.mjs';

/** 느린 열기 기준(ms) — 넘으면 기록에 표시한다 */
const SLOW_OPEN_MS = 8000;

async function openOne(ed, file) {
  const t0 = performance.now();
  await openNative(ed, file);
  await waitFor(async () => {
    const t = await tabs(ed);
    if (t.sessions.length === 1 && t.sessions[0].ready && !t.opening) return true;
    // 열기에 실패하면 알림이 뜬다 — 기다리지 않고 바로 실패로 본다
    if (!t.opening && (await toasts(ed)).some((x) => /로드 실패|열지 못했습니다/.test(x))) throw new Error(`열기 실패: ${(await toasts(ed)).join(' | ')}`);
    return false;
  }, 90_000, `${path.basename(file)} 이 열리지 않았습니다`, 50);
  await ed.page.waitForFunction(() => document.querySelectorAll('#scroll-container canvas').length > 0, { timeout: 30_000 });
  const openMs = ms(t0);
  return openMs;
}

export const tests = [
  {
    name: '견본 문서 전부 열기(데스크탑) — 쪽 수·첫 쪽 그림·시간',
    async run({ browser, url, timings, log }) {
      const desk = createDesk();
      let ed = await openDeskEditor(browser, url, desk);
      const failures = [];
      try {
        for (const file of SAMPLES) {
          const name = path.basename(file);
          try {
            const openMs = await openOne(ed, file);
            await ed.alive(`열기: ${name}`, 15_000);
            const fp = await fingerprint(ed);
            const ink = await firstPageInk(ed);
            // 구역·단 정의 같은 보이지 않는 조판 부호만 있으면 빈 쪽이 맞다
            const visible = Object.keys(fp.controls).filter((k) => !/^(secd|cold|pgnp|pghd|nwno|atno|head|foot|bokm|%\w+)$/i.test(k.trim()));
            const hasContent = fp.textLength > 0 || visible.length > 0;
            const rec = { kind: 'open', doc: name, ms: openMs, pages: fp.pages, paragraphs: fp.paragraphs, controls: fp.controls, ink: Number(ink.toFixed(4)), slow: openMs > SLOW_OPEN_MS };
            timings.push(rec);
            log(JSON.stringify(rec));
            if (fp.pages <= 0) failures.push(`${name}: 쪽 수 ${fp.pages}`);
            if (hasContent && ink < 0.00002) {
              await shot(ed, `open-blank-${name}`);
              failures.push(`${name}: 내용이 있는데 첫 쪽이 빈 화면(잉크 ${ink})`);
            }
            const errs = ed.takeConsoleErrors().filter((t) => !/Failed to load resource/i.test(t));
            if (errs.length) failures.push(`${name}: 콘솔 오류 ${errs.slice(0, 3).join(' || ')}`);
            // 탭 닫기 단추로 닫는다 — 손대지 않았으니 묻지 않아야 한다
            await clickTabClose(ed, 0);
            await waitTabCount(ed, 0, 15_000);
            await ed.alive(`닫기: ${name}`);
          } catch (error) {
            failures.push(`${name}: ${String(error?.message ?? error).slice(0, 300)}`);
            await shot(ed, `open-fail-${name}`).catch(() => {});
            // 화면을 새로 연다 — 다음 문서가 앞 문서 실패에 묶이지 않게
            await ed.close();
            ed = await openDeskEditor(browser, url, desk);
          }
        }
        assert.deepEqual(failures, [], `열기 실패 ${failures.length}건`);
        await checkHealthy(ed, '견본 전부 연 뒤');
      } finally {
        await ed.close();
      }
    },
  },
  {
    name: '브라우저 파일 고르기로 열기(#file-input) — hwp·hwpx·hml',
    async run({ browser, url, timings, log }) {
      const { openEditor } = await import('../lib/harness.mjs');
      const ed = await openEditor(browser, url);
      try {
        const pick = SAMPLES.filter((f) => /KTX\.hwp|form-002\.hwpx|formatting_table\.hml/.test(f));
        for (const [i, file] of pick.entries()) {
          const t0 = performance.now();
          await ed.openDocument(file);
          await waitTabCount(ed, i + 1);
          timings.push({ kind: 'open-input', doc: path.basename(file), ms: ms(t0) });
          const fp = await fingerprint(ed);
          assert.ok(fp.pages > 0, `${path.basename(file)} 쪽 수 0`);
          assert.ok(await firstPageInk(ed) > 0.0005, `${path.basename(file)} 첫 쪽이 빈 화면`);
          await checkHealthy(ed, `파일 고르기 열기: ${path.basename(file)}`);
        }
        const t = await tabs(ed);
        assert.deepEqual(t.sessions.map((s) => s.name), ['KTX.hwp', 'form-002.hwpx', 'formatting_table.hml']);
        log(JSON.stringify(t.tabEls));
        // Ctrl+W 로 차례로 닫는다
        for (let n = 3; n > 0; n--) {
          await key(ed, 'Control+KeyW');
          await waitTabCount(ed, n - 1, 15_000);
        }
        await checkHealthy(ed, '파일 고르기 문서 모두 닫은 뒤');
      } finally {
        await ed.close();
      }
    },
  },
];
