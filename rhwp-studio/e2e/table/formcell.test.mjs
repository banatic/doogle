// 양식 문서 칸에서 클릭 → 타자 → 선택 → 굵게·크기·색 → 되돌리기.
// 칸 문단에 글자가 아닌 것(개체·조판 자리)이 있으면 캐럿 오프셋(논리)과 글자 오프셋이 어긋난다 —
// BlogForm_BookReview.hwp 첫 표 칸: 글자 길이 0 인데 클릭하면 캐럿 오프셋 1.
import {
  Checks, withEditor, openSample, bodyTables, editorState, cellClientRect, healthy, typeText, press, sleep,
  undoDepth, undoTo,
} from './lib.mjs';

/** 캐럿이 있는 칸 문단의 글자와, 글자마다 굵게·크기 */
async function caretParaInfo(ed) {
  return ed.page.evaluate(() => {
    const ih = window.__IH; const w = window.__W;
    const pos = ih.getCursorPosition();
    if (!pos.cellPath) return null;
    const pj = JSON.stringify(pos.cellPath);
    const len = w.getCellParagraphLengthByPath(pos.sectionIndex, pos.parentParaIndex, pj);
    const raw = len ? w.getTextInCellByPath(pos.sectionIndex, pos.parentParaIndex, pj, 0, len) : '';
    const text = typeof raw === 'string' && raw.startsWith('{') ? JSON.parse(raw).text : raw;
    const props = [];
    for (let i = 0; i < len; i++) {
      const p = w.getCellCharPropertiesAtByPath(pos.sectionIndex, pos.parentParaIndex, pj, i);
      props.push({ bold: !!p.bold, italic: !!p.italic, size: p.fontSize });
    }
    return { text, props, off: pos.charOffset };
  });
}

/** 칸 하나에서: 클릭 → 'Edit ' → Shift+Home → Ctrl+B → (크기 키우기 Ctrl+]) → 확인 → 되돌리기 */
async function exerciseCell(ed, c, label, rect, selectKey = 'shift-left') {
  await ed.page.mouse.click(rect.x + Math.max(3, rect.w * 0.02), rect.y + Math.min(10, rect.h / 3));
  await sleep(150);
  const st = await editorState(ed);
  if (!st.pos.cellPath) { c.note(`${label}: 칸 밖`); return false; }
  const depth0 = await undoDepth(ed);
  const before = await caretParaInfo(ed);
  await typeText(ed, 'Edit ');
  const typed = await caretParaInfo(ed);
  const ti = typed.text.indexOf('Edit');
  const typedBold = ti >= 0 ? typed.props[ti].bold : false;
  const typedItalic = ti >= 0 ? !!typed.props[ti].italic : false;
  // 친 'Edit ' 다섯 글자를 고른다(Shift+Home 은 아래 BlogForm 시험이 따로 본다 — 줄 처음 계산은 다른 결함)
  if (selectKey === 'shift-home') await press(ed, 'Home', { mods: ['Shift'] });
  else await press(ed, 'ArrowLeft', { times: 5, mods: ['Shift'] });
  await press(ed, 'b', { mods: ['Control'] });
  await press(ed, 'i', { mods: ['Control'] });
  await sleep(200);
  await healthy(ed, c, `${label}: 타자·선택·굵게·크기`);
  const after = await caretParaInfo(ed);
  const idx = after.text.indexOf('Edit');
  c.ok(idx >= 0, `${label}: 친 글자가 칸에 있다 (${JSON.stringify(after.text)})`);
  if (idx >= 0) {
    const edited = after.props.slice(idx, idx + 4);
    c.ok(edited.every((p) => p.bold === !typedBold), `${label}: 'Edit' 굵게가 바뀌었다 (${typedBold} → ${JSON.stringify(edited.map((p) => p.bold))}, 클릭 오프셋 ${before.off}, 칸 글자 ${JSON.stringify(before.text)})`);
    c.ok(edited.every((p) => p.italic === !typedItalic), `${label}: 'Edit' 기울임이 바뀌었다 (${typedItalic} → ${JSON.stringify(edited.map((p) => p.italic))})`);
    // 원래 있던 글자 서식은 그대로
    const orig = after.props.filter((_, i) => i < idx || i >= idx + 5).map((p) => `${p.bold}${p.italic}`);
    const origBefore = before.props.map((p) => `${p.bold}${p.italic}`);
    c.eq(orig, origBefore, `${label}: 고르지 않은 원래 글자 서식은 그대로`);
  }
  await undoTo(ed, depth0);
  await healthy(ed, c, `${label}: 되돌리기`);
  const back = await caretParaInfo(ed);
  if (back) c.eq(back.text, before.text, `${label}: 되돌리면 칸 글자 원래대로`);
  await press(ed, 'Escape');
  return true;
}

function formTest(sample, maxCells) {
  return {
    name: `${sample} 칸에서 클릭 → 타자 → 선택 → 굵게·기울임 → 되돌리기`,
    timeoutMs: 300_000,
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await openSample(ed, sample);
        await healthy(ed, c, '견본 열기', 15000);
        const tables = await bodyTables(ed);
        let done = 0;
        for (const t of tables) {
          for (let k = 0; k < t.cells && done < maxCells; k++) {
            let r;
            try { r = await cellClientRect(ed, 0, t.para, t.ci, k); } catch { continue; }
            if (r.w < 12 || r.h < 8) continue;
            if (await exerciseCell(ed, c, `표 ${t.para}/${t.ci} 칸 ${k}`, r)) done++;
            if (c.fails.length > 4) break;
          }
          if (done >= maxCells || c.fails.length > 4) break;
        }
        c.ok(done > 0, `시험한 칸 수 ${done}`);
      });
      c.done();
    },
  };
}

export const tests = [
  {
    name: 'BlogForm_BookReview.hwp 첫 칸(글자 0·캐럿 1): Edit → Shift+Home → Ctrl+B → 되돌리기',
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await openSample(ed, 'BlogForm_BookReview.hwp');
        const [t] = await bodyTables(ed);
        const r = await cellClientRect(ed, 0, t.para, t.ci, 0);
        await exerciseCell(ed, c, '첫 칸', r, 'shift-home');
      });
      c.done();
    },
  },
  formTest('BlogForm_BookReview.hwp', 6),
  formTest('form-002.hwpx', 6),
  // field-01.hwp 는 본문 누름틀만 있고 표가 없다(표 영역 밖) — 넣지 않는다.
];
