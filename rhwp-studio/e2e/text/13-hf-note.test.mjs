// 머리말·각주 안 글 편집: 두 번 눌러 머리말 들어가기, 타자·한글 조합·굵게, Esc 로 나오기, 되돌리기, 저장 왕복.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { T, eq, ok, sleep } from './lib.mjs';

async function headerText(h) {
  return h.page.evaluate(() => {
    const { wasm } = window.__tses();
    try {
      const hf = JSON.parse(wasm.getHeaderFooter(0, true, 0));
      return hf.exists ? (hf.text ?? hf.paragraphs?.map((p) => p.text).join('\n') ?? JSON.stringify(hf)) : null;
    } catch (e) { return `ERR ${e}`; }
  });
}

export default [
  T('머리말 — 두 번 눌러 들어가 타자·조합·Esc·되돌리기', async (h) => {
    await h.newDoc();
    await h.type('body');
    // 쪽 위쪽 여백(머리말 자리)을 두 번 누른다
    const pt = await h.pointOf({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 });
    const hy = pt.y - 40;
    await h.multiClick(pt.x + 10, hy, 2);
    const mode = await h.page.waitForFunction(() => window.__tses().ih.cursor.isInHeaderFooter(), { timeout: 3000 }).then(() => true, () => false);
    ok(mode, '머리말 편집 모드로 들어가야 한다');
    await h.type('Head');
    await h.composeSyllables(['ㅁ', '머'], '머');
    await h.composeSyllables(['ㄹ', '리'], '리');
    await h.settle('머리말 조합');
    const t = await headerText(h);
    ok(t && t.includes('Head머리'), `머리말 글: ${t}`);
    eq(await h.texts(), ['body'], '본문은 그대로');
    await h.press('Escape');
    ok(!(await h.page.evaluate(() => window.__tses().ih.cursor.isInHeaderFooter())), 'Esc 로 나옴');
    ok(await h.focused(), '나온 뒤 편집 초점');
    await h.type('X');
    ok((await h.texts())[0].includes('X'), '본문 타자 이어짐');
    // 되돌리기로 머리말 글이 사라지는 쪽으로 간다
    for (let i = 0; i < 8; i++) await h.press('Control+z');
    const t2 = await headerText(h);
    ok(!t2 || !t2.includes('Head'), `되돌리기 뒤 머리말 글: ${t2}`);
  }),

  T('머리말 글 저장(hwpx) 왕복', async (h) => {
    await h.newDoc();
    const pt = await h.pointOf({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 });
    await h.multiClick(pt.x + 10, pt.y - 40, 2);
    ok(await h.page.evaluate(() => window.__tses().ih.cursor.isInHeaderFooter()), '머리말 모드');
    await h.type('Header line');
    await h.press('Escape');
    const before = await headerText(h);
    const bytes = await h.page.evaluate(() => Array.from(window.__tses().wasm.exportHwpx()));
    const file = path.join(os.tmpdir(), `doogle-e2e-text-hf-${process.pid}.hwpx`);
    await fs.writeFile(file, Buffer.from(bytes));
    try { await h.open(file); } finally { await fs.rm(file, { force: true }); }
    eq(await headerText(h), before, '다시 연 뒤 머리말 글');
  }),

  T('각주 넣기 → 각주 안 타자·조합 → 나와서 본문 타자 → 되돌리기', async (h) => {
    await h.newDoc();
    await h.type('note here');
    await h.exec('insert:footnote');
    await h.settle('각주 넣기');
    const inNote = await h.page.evaluate(() => window.__tses().ih.cursor.isInFootnote());
    ok(inNote, '각주 편집으로 들어가야 한다');
    await h.type('fn ');
    await h.composeSyllables(['ㄱ', '가'], '가');
    await h.settle('각주 조합');
    const info = await h.page.evaluate(() => {
      const { wasm } = window.__tses();
      const ctrls = wasm.getControls().filter((c) => /fn|foot/i.test(c.ctrlId));
      if (!ctrls.length) return null;
      const c = ctrls[0];
      return wasm.getFootnoteInfo(0, c.para, c.controlIndex);
    });
    ok(info && info.texts.join('').includes('fn 가'), `각주 글: ${JSON.stringify(info)}`);
    await h.press('Escape');
    await h.settle('각주 나오기');
    ok(!(await h.page.evaluate(() => window.__tses().ih.cursor.isInFootnote())), '각주에서 나옴');
    await h.press('End');
    await h.type('!');
    ok((await h.paraText(0)).endsWith('!'), `본문 타자: ${await h.paraText(0)}`);
  }),
];
