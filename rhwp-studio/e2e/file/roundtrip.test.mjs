// 견본 문서 전부: 열기 → 그대로 저장(Ctrl+S) → 닫고 다시 열기 — 쪽·문단·글·개체(표·그림…) 수가 같은가.
// 형식 바꿔 저장(HWP→HWPX, HWPX→HWP) 왕복도 문서마다 잰다. 달라지는 문서를 목록으로 남긴다(screenshots/file/roundtrip.json).
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  clickModal, createDesk, diffFingerprint, fingerprint, focusedDirty, hasModal, key, ms, openDeskEditor, openNative, SAMPLES, SHOTS,
  sleep, tabs, tempDir, waitFocusedName, waitFor, waitModal, waitTabCount,
} from './lib.mjs';

async function closeAll(ed) {
  for (let n = (await tabs(ed)).sessions.length; n > 0; n--) {
    await key(ed, 'Control+KeyW');
    // 형식을 바꿔 저장한 문서 등은 깨끗하다 — 묻는 창이 뜨면 저장 안 함
    await sleep(200);
    if (await hasModal(ed)) await clickModal(ed, /저장 안 함/);
    await waitTabCount(ed, n - 1, 15_000);
  }
}

/** 지금 문서를 저장(Ctrl+S). HML 처럼 형식을 골라야 하면 기본(첫) 선택으로, OS 대화상자는 saveTo 로. */
async function saveFocused(ed, desk, saveTo, choose = /^(저장|확인)/) {
  const before = desk.writes().length;
  desk.nextSave = saveTo ?? null;
  await key(ed, 'Control+KeyS');
  await waitFor(async () => desk.writes().length > before || (await hasModal(ed)) || ed.dialogs.length > 0, 60_000, '저장이 시작되지 않았습니다');
  if (await hasModal(ed)) {
    await clickModal(ed, choose);
  }
  await waitFor(async () => desk.writes().length > before || ed.dialogs.length > 0, 60_000, '저장이 끝나지 않았습니다');
  if (ed.dialogs.length) throw new Error(`저장 실패 알림: ${ed.dialogs.map((d) => d.message).join(' | ')}`);
  return desk.writes().at(-1);
}

async function saveAs(ed, desk, command, saveTo) {
  const before = desk.writes().length;
  desk.nextSave = saveTo;
  await ed.page.evaluate((cmd) => { void window.rhwpStudio.automation.execute(cmd, {}, { allowDialog: true }); }, command);
  await waitModal(ed);
  await clickModal(ed, /^저장$|확인/);
  await waitFor(async () => desk.writes().length > before || ed.dialogs.length > 0, 60_000, `${command} 가 끝나지 않았습니다`);
  if (ed.dialogs.length) throw new Error(`저장 실패 알림: ${ed.dialogs.map((d) => d.message).join(' | ')}`);
}

export const tests = [
  {
    name: '견본 전부 그대로 저장 → 다시 열기 왕복(같은 형식)과 형식 바꿔 저장 왕복',
    async run({ browser, url, timings, log }) {
      const dir = await tempDir('roundtrip');
      const desk = createDesk();
      let ed = await openDeskEditor(browser, url, desk);
      const report = [];
      try {
        for (const src of SAMPLES) {
          const name = path.basename(src);
          const ext = path.extname(name).toLowerCase();
          const work = path.join(dir, name);
          await fs.copyFile(src, work);
          const row = { doc: name };
          try {
            await openNative(ed, work);
            await waitFocusedName(ed, name);
            const original = await fingerprint(ed);
            row.original = { pages: original.pages, paragraphs: original.paragraphs, controls: original.controls };
            // 1) 같은 형식 그대로 저장(HML 은 HWP/HWPX 중 고르는 창이 뜬다 → 기본 선택)
            const t0 = performance.now();
            const savedTo = await saveFocused(ed, desk, ext === '.hml' ? path.join(dir, name.replace(/\.hml$/i, '.hwpx')) : null, ext === '.hml' ? /HWPX/ : undefined);
            row.saveMs = ms(t0);
            timings.push({ kind: 'save', doc: name, ms: row.saveMs, slow: row.saveMs > 5000 });
            await waitFor(async () => !(await focusedDirty(ed)), 10_000, '저장 뒤에도 "저장 안 됨"');
            await closeAll(ed);
            const t1 = performance.now();
            await openNative(ed, savedTo);
            await waitFocusedName(ed, path.basename(savedTo));
            row.reopenMs = ms(t1);
            const same = await fingerprint(ed);
            row.same = diffFingerprint(original, same);
            await ed.alive(`왕복 ${name}`);
            await closeAll(ed);
            // 2) 형식 바꿔 저장: hwp/hml → hwpx, hwpx → hwp
            const toHwpx = ext !== '.hwpx';
            const conv = path.join(dir, `${path.basename(name, ext)}.conv${toHwpx ? '.hwpx' : '.hwp'}`);
            await openNative(ed, work);
            await waitFocusedName(ed, name);
            await saveAs(ed, desk, toHwpx ? 'file:save-as-hwpx' : 'file:save-as-hwp', conv);
            await closeAll(ed);
            await openNative(ed, conv);
            await waitFocusedName(ed, path.basename(conv));
            const converted = await fingerprint(ed);
            row.convert = { to: toHwpx ? 'hwpx' : 'hwp', diff: diffFingerprint(original, converted) };
            await ed.alive(`형식 왕복 ${name}`);
            const errs = ed.takeConsoleErrors().filter((t) => !/Failed to load resource|HML/.test(t));
            if (errs.length) row.consoleErrors = errs.slice(0, 3);
            await closeAll(ed);
          } catch (error) {
            row.error = String(error?.message ?? error).slice(0, 400);
            await ed.close();
            ed = await openDeskEditor(browser, url, desk);
          }
          ed.dialogs.length = 0;
          report.push(row);
          log(JSON.stringify({ doc: name, saveMs: row.saveMs, same: row.same, convert: row.convert?.diff, error: row.error }));
        }
      } finally {
        await ed.close();
        await fs.mkdir(SHOTS, { recursive: true });
        await fs.writeFile(path.join(SHOTS, 'roundtrip.json'), JSON.stringify(report, null, 2));
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
      // 같은 형식 왕복은 쪽 수까지 같아야 한다. 오류·저장 실패는 실패.
      // HML 은 같은 형식으로 저장할 수 없어(HWP/HWPX 로 바꿔 저장) 그 차이는 형식 바꿈 차이로 기록만 한다
      const broken = report.filter((r) => r.error || (r.same && r.same.length && !/\.hml$/i.test(r.doc)) || r.consoleErrors);
      assert.deepEqual(broken.map((r) => `${r.doc}: ${r.error ?? ''}${(r.same ?? []).join(', ')}${r.consoleErrors ? ` 콘솔: ${r.consoleErrors.join(' | ')}` : ''}`), [],
        '같은 형식 왕복에서 달라진 문서');
    },
  },
];
