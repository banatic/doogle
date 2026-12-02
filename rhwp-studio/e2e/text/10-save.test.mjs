// 저장(hwp/hwpx) → 다시 열어 글·서식 유지.
// 저장 바이트는 화면의 저장이 쓰는 내보내기(exportHwp/exportHwpx)로 얻고, 다시 열기는 파일 고르기(#file-input)로 한다.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { T, eq, ok, sameSnapshot, sleep } from './lib.mjs';
import { PUBLIC_SAMPLES } from '../lib/harness.mjs';

async function formattedDoc(h) {
  await h.newDoc();
  await h.type('Bold italic normal');
  await h.press('Home');
  for (let i = 0; i < 4; i++) await h.chord('Shift+ArrowRight');
  await h.press('Control+b');
  await h.press('ArrowRight');
  await h.press('ArrowRight');
  for (let i = 0; i < 6; i++) await h.chord('Shift+ArrowRight');
  await h.press('Control+i');
  await h.press('End');
  await h.press('Enter');
  await h.press('Alt+Shift+c');
  await h.composeSyllables(['ㄱ', '가', '가'], '가');
  await h.composeSyllables(['ㅇ', '우'], '우');
  await h.composeSyllables(['ㄷ', '데'], '데');
  await h.press('Shift+Enter');
  await h.type('soft break');
  await h.press('Enter');
  await h.press('Tab');
  await h.type('tab');
  await h.page.select('#linespacing-select', '200');
  await h.settle('줄 간격');
  await h.press('Enter');
  await h.press('Control+]'); await h.press('Control+]');
  await h.type('Bigger');
  await h.press('Enter');
  await h.exec('format:toggle-numbering');
  await h.type('numbered');
  await h.settle('서식 문서');
}

async function roundTrip(h, kind) {
  const bytes = await h.page.evaluate((k) => Array.from(k === 'hwpx' ? window.__tses().wasm.exportHwpx() : window.__tses().wasm.exportHwp()), kind);
  ok(bytes.length > 100, `${kind} 내보내기 크기 ${bytes.length}`);
  const file = path.join(os.tmpdir(), `doogle-e2e-text-${process.pid}-${Date.now()}.${kind}`);
  await fs.writeFile(file, Buffer.from(bytes));
  try {
    await h.open(file);
    await sleep(500);
  } finally { await fs.rm(file, { force: true }); }
}

export default [
  T('서식 문서 hwp 저장 → 다시 열기', async (h) => {
    await formattedDoc(h);
    const before = await h.snapshot();
    await roundTrip(h, 'hwp');
    const after = await h.snapshot();
    sameSnapshot(after, before, 'hwp 왕복 뒤 글·서식');
  }),

  T('서식 문서 hwpx 저장 → 다시 열기', async (h) => {
    await formattedDoc(h);
    const before = await h.snapshot();
    await roundTrip(h, 'hwpx');
    const after = await h.snapshot();
    sameSnapshot(after, before, 'hwpx 왕복 뒤 글·서식');
  }),

  T('견본 hwp 편집 → hwp·hwpx 저장 → 다시 열기', async (h) => {
    await h.open(path.join(PUBLIC_SAMPLES, 'biz_plan.hwp'));
    await h.clickBodyStart();
    await h.type('[편집] ');
    await h.press('Shift+End');
    await h.press('Control+u');
    const before = await h.snapshot(120);
    await roundTrip(h, 'hwp');
    sameSnapshot(await h.snapshot(120), before, '견본 hwp 왕복');
    await roundTrip(h, 'hwpx');
    sameSnapshot(await h.snapshot(120), before, '견본 hwp→hwpx 왕복');
  }),

  T('다시 연 문서에서 바로 타자·되돌리기', async (h) => {
    await formattedDoc(h);
    await roundTrip(h, 'hwpx');
    await h.clickBodyStart();
    await h.type('Z');
    eq((await h.paraText(0)).startsWith('Z'), true, '다시 연 문서 타자');
    await h.press('Control+z');
    eq((await h.paraText(0)).startsWith('Bold'), true, '되돌리기');
    ok(!(await h.page.evaluate(() => window.__tses().ih.canUndo())), '다시 연 문서의 되돌리기 기록은 열기 뒤부터');
  }),
];
