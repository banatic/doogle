// 견본 문서마다: 열기 → 본문 처음 누르기 → 영문·한글 타자, Enter, 굵게, Backspace → 전부 되돌리면 원본과 같다.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { T, ok, sameSnapshot, sleep } from './lib.mjs';
import { PUBLIC_SAMPLES } from '../lib/harness.mjs';

const files = (await fs.readdir(PUBLIC_SAMPLES)).filter((f) => /\.(hwp|hwpx)$/i.test(f)).sort();

export default files.map((f) => T(`견본 ${f} — 타자·서식 뒤 전부 되돌리면 원본`, async (h) => {
  await h.open(path.join(PUBLIC_SAMPLES, f));
  const initial = await h.snapshot(150);
  await h.page.keyboard.down('Control'); await h.page.keyboard.press('Home'); await h.page.keyboard.up('Control');
  await h.clickBodyStart();
  await h.type('Edit ');
  await h.composeSyllables(['ㅍ', '편'], '편');
  await h.composeSyllables(['ㅈ', '지', '집'], '집');
  await h.settle('조합');
  await h.press('Shift+Home');
  await h.press('Control+b');
  await h.press('End');
  await h.press('Enter');
  await h.type('new');
  await h.press('Backspace');
  await h.press('Backspace');
  await sleep(300);
  let n = 0;
  while (n < 60 && await h.page.evaluate(() => window.__tses().ih.canUndo())) { await h.chord('Control+z'); n++; }
  await h.settle('되돌리기');
  ok(n > 0, '되돌릴 것이 있어야');
  sameSnapshot(await h.snapshot(150), initial, `${f}: 전부 되돌린 뒤 원본과 같아야`);
}));
