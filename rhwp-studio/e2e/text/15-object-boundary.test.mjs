// 개체(표·글자처럼 놓인 그림)·쪽 나눔 경계의 Backspace/Delete → 되돌리기.
// 한컴: 표 뒤 빈 문단에서 Backspace 는 빈 문단만 지우고 캐럿은 표 뒤에 선다. 되돌리면 구조가 그대로 돌아온다.
import path from 'node:path';
import { T, eq, ok, sameSnapshot, sleep } from './lib.mjs';
import { PUBLIC_SAMPLES, REPO_ROOT } from '../lib/harness.mjs';

const TABLE_DOC = path.join(REPO_ROOT, 'doogle-agent', 'eval', '.fixtures', 'table-001.hwp');

/** 문단 구조: 글자 길이·논리 길이·개체 자리 */
const structure = (h) => h.page.evaluate(() => {
  const { wasm } = window.__tses();
  const out = [];
  for (let s = 0; s < wasm.getSectionCount(); s++) {
    const n = wasm.getParagraphCount(s);
    for (let p = 0; p < n; p++) {
      const len = wasm.getParagraphLength(s, p);
      out.push(`${s}:${p} len=${len} logical=${wasm.getLogicalLength(s, p)} ctrl=[${wasm.getControlTextPositions(s, p)}] ${len ? wasm.getTextRange(s, p, 0, Math.min(len, 12)) : ''}`);
    }
  }
  return out;
});
const cursor = (h) => h.page.evaluate(() => { const c = window.__tses().ih.getCursorPosition(); return `${c.paragraphIndex}:${c.charOffset}`; });
async function undoAll(h) {
  for (let i = 0; i < 40 && await h.page.evaluate(() => window.__tses().ih.canUndo()); i++) await h.chord('Control+z');
  await h.settle('되돌리기');
}

export default [
  T('표 뒤 빈 문단 맨 앞 Backspace → 빈 문단만 지우고 캐럿은 표 뒤 → Enter → 되돌리기로 원상', async (h) => {
    await h.open(TABLE_DOC);
    const s0 = await structure(h);
    const snap0 = await h.snapshot();
    await h.clickBodyStart();
    await h.press('Control+End');
    const last = s0.length - 1;
    eq(await cursor(h), `${last}:0`, 'Ctrl+End 는 표 뒤 빈 문단');
    await h.press('Backspace');
    const s1 = await structure(h);
    eq(s1.length, s0.length - 1, '빈 문단 하나가 사라진다');
    eq(s1, s0.slice(0, -1), '표 문단은 그대로');
    const tableLogical = await h.page.evaluate((p) => window.__tses().wasm.getLogicalLength(0, p), last - 1);
    eq(await cursor(h), `${last - 1}:${tableLogical}`, '캐럿은 표 뒤(표 문단의 논리 끝)');
    await h.press('Enter');
    eq(await structure(h), s0, 'Enter 로 표 뒤에 빈 문단이 다시 생긴다(표 앞이 아니라)');
    await undoAll(h);
    eq(await structure(h), s0, '모두 되돌리면 처음 구조');
    sameSnapshot(await h.snapshot(), snap0, '모두 되돌리면 처음 글·서식');
  }),

  T('표 문단 끝(표 뒤)에서 Delete → 다음 빈 문단 합치기 → 되돌리기', async (h) => {
    await h.open(TABLE_DOC);
    const s0 = await structure(h);
    await h.clickBodyStart();
    await h.press('Control+End');
    await h.press('Backspace');
    await h.press('Enter');          // 원래 구조, 캐럿은 새 빈 문단
    await h.press('ArrowLeft');      // 표 뒤
    const c = await cursor(h);
    await h.press('Delete');
    eq((await structure(h)).length, s0.length - 1, 'Delete 로 빈 문단 합치기');
    eq(await cursor(h), c, '캐럿 그대로');
    await h.press('Control+z');
    eq(await structure(h), s0, 'Delete 되돌리기');
    await undoAll(h);
    eq(await structure(h), s0, '모두 되돌리기');
  }),

  T('표 뒤에 글을 쓰고 그 사이에서 Enter·Backspace → 되돌리기', async (h) => {
    await h.open(TABLE_DOC);
    const s0 = await structure(h);
    const snap0 = await h.snapshot();
    await h.clickBodyStart();
    await h.press('Control+End');
    await h.press('Backspace');
    await h.type('abc');
    await h.press('ArrowLeft'); await h.press('ArrowLeft');
    await h.press('Enter');
    const t = await structure(h);
    ok(t.some((x) => /len=1 logical=2 ctrl=\[0\] a$/.test(x)) && t.some((x) => /len=2 .* bc$/.test(x)), `표 + a | bc 로 나뉜다: ${JSON.stringify(t)}`);
    await h.press('Backspace');
    ok((await structure(h)).some((x) => /abc$/.test(x)), '합치기');
    await undoAll(h);
    eq(await structure(h), s0, '모두 되돌리기 구조');
    sameSnapshot(await h.snapshot(), snap0, '모두 되돌리기 글');
  }),

  T('표(글자처럼) 뒤 글자에 굵게·기울임 — 고른 글자에만, 문단 끝까지 골라도 실패 없음', async (h) => {
    await h.open(TABLE_DOC);
    await h.clickBodyStart();
    await h.press('Control+End');
    await h.press('Backspace');
    await h.type('abcdef');
    await h.press('ArrowLeft'); await h.press('ArrowLeft');
    await h.chord('Shift+ArrowLeft'); await h.chord('Shift+ArrowLeft');   // "cd"
    await h.press('Control+b');
    const p = (await h.cursor()).para;
    const map = await h.page.evaluate((pp) => { const w = window.__tses().wasm; let s = ''; for (let i = 0; i < 6; i++) s += w.getCharPropertiesAt(0, pp, i).bold ? 'B' : '.'; return s; }, p);
    eq(map, '..BB..', '고른 c·d 만 굵게');
    await h.press('End');
    await h.chord('Shift+Home');
    await h.press('Control+i');                                            // settle 이 콘솔 오류를 잡는다
    const it = await h.page.evaluate((pp) => { const w = window.__tses().wasm; let s = ''; for (let i = 0; i < 6; i++) s += w.getCharPropertiesAt(0, pp, i).italic ? 'I' : '.'; return s; }, p);
    eq(it, 'IIIIII', '문단 전체 기울임');
    await h.press('Control+z'); await h.press('Control+z');
    const back = await h.page.evaluate((pp) => { const w = window.__tses().wasm; let s = ''; for (let i = 0; i < 6; i++) { const c = w.getCharPropertiesAt(0, pp, i); s += c.bold || c.italic ? 'X' : '.'; } return s; }, p);
    eq(back, '......', '되돌리기');
  }),

  T('쪽 나눔(Ctrl+Enter) 앞뒤 Backspace/Delete → 되돌리기', async (h) => {
    await h.newDoc();
    await h.type('first');
    await h.press('Control+Enter');
    await h.type('second');
    const s0 = await structure(h);
    eq(await h.pageCount(), 2, '쪽 나눔으로 2쪽');
    await h.press('Home');
    await h.press('Backspace');
    const s1 = await structure(h);
    ok(s1.length <= s0.length, '쪽 나눔 앞에서 Backspace');
    await h.press('Control+z');
    eq(await structure(h), s0, 'Backspace 되돌리기');
    eq(await h.pageCount(), 2, '쪽 수 복원');
    await h.press('Control+Home'); await h.press('End');
    await h.press('Delete');
    await h.press('Control+z');
    eq(await structure(h), s0, 'Delete 되돌리기');
  }),

  ...['tac-case-001.hwp', 'biz_plan.hwp', 'footnote-01.hwp', 'kps-ai.hwp'].map((f) => T(`견본 ${f} — 문단 경계마다 Backspace·Delete 뒤 되돌리기`, async (h) => {
    await h.open(path.join(PUBLIC_SAMPLES, f));
    const s0 = await structure(h);
    const snap0 = await h.snapshot(200);
    const n = Math.min(await h.page.evaluate(() => window.__tses().wasm.getParagraphCount(0)), 25);
    const bad = [];
    for (let p = 1; p < n; p++) {
      for (const [where, key] of [['start', 'Backspace'], ['end', 'Delete']]) {
        const pos = await h.page.evaluate((pp, w) => {
          const { wasm, ih } = window.__tses();
          const target = w === 'start' ? { sectionIndex: 0, paragraphIndex: pp, charOffset: 0 }
            : { sectionIndex: 0, paragraphIndex: pp - 1, charOffset: wasm.getLogicalLength(0, pp - 1) };
          return ih.moveCursorTo(target) ? `${target.paragraphIndex}:${target.charOffset}` : null;
        }, p, where);
        if (!pos) continue;
        await h.chord(key);
        await h.settle(`${f} ${pos} ${key}`);
        if (await h.page.evaluate(() => window.__tses().ih.canUndo())) await h.chord('Control+z');
        await h.settle('되돌리기');
        const s = await structure(h);
        if (JSON.stringify(s) !== JSON.stringify(s0)) { bad.push(`${pos} ${key}: ${s.find((x, i) => x !== s0[i]) ?? `문단 수 ${s.length}≠${s0.length}`}`); await undoAll(h); break; }
      }
      if (bad.length > 3) break;
    }
    eq(bad, [], `${f}: 경계 편집 뒤 되돌리기가 원래 구조로 돌아와야`);
    sameSnapshot(await h.snapshot(200), snap0, `${f}: 글·서식`);
  })),
];
