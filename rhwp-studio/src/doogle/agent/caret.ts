/**
 * 에이전트 쓰기·되돌리기 뒤 사용자 캐럿 자리 맞추기.
 *
 * 에이전트는 사용자 캐럿과 상관없는 자리를 고친다. 캐럿 앞에서 문단을 넣거나 지우면 캐럿의 문단 번호
 * (표 칸이면 표를 둔 본문 문단 번호)가 다른 문단을 가리키게 된다. 그대로 두면 다음 타자가 엉뚱한 곳·없는 칸으로
 * 가서 사라지고, 그 뒤 실행 취소가 "셀 …" 오류로 실패해 문서 편집이 잠겼다(E2E fuzz). 문서를 통째로 바꾸는
 * 되돌리기(지점·거절·undo)도 캐럿이 없는 문단을 가리킬 수 있다.
 *
 * 쓰기의 Touch(편집 후 범위 [paraStart, paraEnd], 그 뒤 문단이 paraDelta 만큼 밀림)로 번호를 옮기고,
 * 지금 문서에서 그 자리가 유효한지 확인해 아니면 가장 가까운 본문 자리로 내린다.
 */
import type { Engine } from './engine-adapter.ts';
import type { CaretPosition } from './types.ts';
import type { Touch } from './write-tools.ts';

function isCellCaret(pos: CaretPosition): boolean {
  return typeof pos.parentParaIndex === 'number' && (typeof pos.controlIndex === 'number' || (pos.cellPath?.length ?? 0) > 0);
}

/** 바뀐 것이 있으면 새 캐럿, 그대로면 null */
export function remapCaretAfterEdit(engine: Engine, pos: CaretPosition, touches: Touch[]): CaretPosition | null {
  if (!pos || typeof pos.sectionIndex !== 'number' || typeof pos.paragraphIndex !== 'number') return null;
  const sec = pos.sectionIndex;
  const inCell = isCellCaret(pos);
  let p = inCell ? pos.parentParaIndex! : pos.paragraphIndex;
  for (const t of touches) {
    if (t.sectionIdx !== sec || t.cell || t.wholeSection || t.reorders || !t.paraDelta) continue;
    const oldEnd = t.paraEnd - t.paraDelta;
    if (p > oldEnd) p += t.paraDelta;
  }
  let next: CaretPosition = inCell ? { ...pos, parentParaIndex: p } : { ...pos, paragraphIndex: p };
  next = validCaret(engine, next);
  const same = next.paragraphIndex === pos.paragraphIndex && next.charOffset === pos.charOffset
    && next.parentParaIndex === pos.parentParaIndex && next.cellIndex === pos.cellIndex && next.cellParaIndex === pos.cellParaIndex;
  return same ? null : next;
}

/** 지금 문서에서 유효한 자리로 — 칸이 없어졌으면 그 본문 문단으로, 문단이 없어졌으면 마지막 문단으로 */
export function validCaret(engine: Engine, pos: CaretPosition): CaretPosition {
  const sec = Math.min(Math.max(0, pos.sectionIndex), Math.max(0, engine.sectionCount() - 1));
  const count = engine.paragraphCount(sec);
  if (count <= 0) return pos;
  const body = (para: number, offset: number): CaretPosition => {
    const q = Math.min(Math.max(0, para), count - 1);
    const len = engine.length(sec, q);
    const { parentParaIndex: _a, controlIndex: _b, cellIndex: _c, cellParaIndex: _d, cellPath: _e, isTextBox: _f, ...rest } = pos;
    return { ...rest, sectionIndex: sec, paragraphIndex: q, charOffset: Math.min(Math.max(0, offset), len) };
  };
  if (!isCellCaret(pos)) return body(pos.paragraphIndex, pos.charOffset);
  const parent = pos.parentParaIndex!;
  if (parent < 0 || parent >= count) return body(parent, 0);
  if (pos.isTextBox) return pos; // 글상자 안 — 번호만 옮기고 더 따지지 않는다
  const path = pos.cellPath ?? [];
  const controlIdx = typeof pos.controlIndex === 'number' ? pos.controlIndex : path[0]?.controlIndex;
  const cellIdx = typeof pos.cellIndex === 'number' ? pos.cellIndex : path[0]?.cellIndex;
  if (typeof controlIdx !== 'number' || typeof cellIdx !== 'number') return body(parent, 0);
  try {
    const dims = engine.tableDims(sec, parent, controlIdx);
    if (cellIdx < 0 || cellIdx >= dims.cellCount) return body(parent, 0);
    if (path.length > 1) return { ...pos, sectionIndex: sec }; // 중첩 표 — 바깥 표가 그대로면 둔다
    const cell = { paraIdx: parent, controlIdx, cellIdx };
    const paras = engine.cellParagraphCount(sec, cell);
    const cp = typeof pos.cellParaIndex === 'number' ? pos.cellParaIndex : pos.paragraphIndex;
    if (paras <= 0) return body(parent, 0);
    const q = Math.min(Math.max(0, cp), paras - 1);
    const len = engine.length(sec, q, cell);
    const offset = Math.min(Math.max(0, pos.charOffset), len);
    const cellPath = path.length === 1 ? [{ ...path[0], cellParaIndex: q }] : path;
    return { ...pos, sectionIndex: sec, paragraphIndex: q, cellParaIndex: q, charOffset: offset, ...(cellPath.length ? { cellPath } : {}) };
  } catch {
    // 그 자리에 표가 없다(지워졌거나 옮겨졌다)
    return body(parent, 0);
  }
}
