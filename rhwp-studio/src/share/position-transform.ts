/**
 * [doogle 공유] 남의 편집이 들어올 때 내 캐럿·선택 위치를 따라 옮긴다.
 *
 * 옮기지 않으면 남이 같은 문단 앞쪽에 글을 넣을 때마다 내 캐럿이 글자 사이로 미끄러진다
 * (위치는 숫자 그대로인데 그 앞 글자 수가 바뀌므로). 흔한 본문 편집만 다룬다 — 나머지는
 * 적용 뒤 clampBodyPosition 이 유효한 자리로만 끌어온다.
 */

export interface MutablePos {
  sectionIndex: number;
  paragraphIndex: number;
  charOffset: number;
  parentParaIndex?: number;
}

export interface ParaInfo {
  paragraphLength(sec: number, para: number): number;
  paragraphCount(sec: number): number;
  sectionCount(): number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 호출 하나가 **실행되기 직전**에 부른다(문단 합치기는 앞 문단 길이를 실행 전에 읽어야 한다). */
export function transformPosition(pos: MutablePos, m: string, a: unknown[], info: ParaInfo): void {
  const sec = num(a[0]);
  const para = num(a[1]);
  if (sec === null || para === null || sec !== pos.sectionIndex) return;
  const inCell = pos.parentParaIndex !== undefined;
  switch (m) {
    case 'insertText':
    case 'insertTextLogical': {
      const off = num(a[2]);
      const text = typeof a[3] === 'string' ? a[3] : '';
      if (inCell || off === null || para !== pos.paragraphIndex) return;
      if (off < pos.charOffset) pos.charOffset += text.length;
      return;
    }
    case 'deleteText': {
      const off = num(a[2]);
      const count = num(a[3]);
      if (inCell || off === null || count === null || para !== pos.paragraphIndex) return;
      if (pos.charOffset > off) pos.charOffset -= Math.min(count, pos.charOffset - off);
      return;
    }
    case 'replaceBodyTextLocal': {
      const off = num(a[2]);
      const del = num(a[3]);
      const text = typeof a[4] === 'string' ? a[4] : '';
      if (inCell || off === null || del === null || para !== pos.paragraphIndex) return;
      if (pos.charOffset > off) {
        const removed = Math.min(del, pos.charOffset - off);
        pos.charOffset += text.length - removed;
      }
      return;
    }
    case 'splitParagraph': {
      const off = num(a[2]);
      if (off === null) return;
      if (inCell) {
        if (pos.parentParaIndex! > para) pos.parentParaIndex! += 1;
        return;
      }
      if (pos.paragraphIndex > para) pos.paragraphIndex += 1;
      else if (pos.paragraphIndex === para && pos.charOffset > off) {
        pos.paragraphIndex += 1;
        pos.charOffset -= off;
      }
      return;
    }
    case 'mergeParagraph': {
      // para 를 para-1 끝에 붙인다
      if (para <= 0) return;
      if (inCell) {
        if (pos.parentParaIndex! >= para) pos.parentParaIndex! -= 1;
        return;
      }
      if (pos.paragraphIndex === para) {
        let prevLen = 0;
        try { prevLen = info.paragraphLength(sec, para - 1); } catch { /* 모른다 — 문단 첫머리로 */ }
        pos.paragraphIndex = para - 1;
        pos.charOffset += prevLen;
      } else if (pos.paragraphIndex > para) {
        pos.paragraphIndex -= 1;
      }
      return;
    }
    default:
      return;
  }
}

/** 본문 위치를 지금 문서에서 유효한 자리로 끌어온다. 바꿨으면 true. */
export function clampBodyPosition(pos: MutablePos, info: ParaInfo): boolean {
  let changed = false;
  const secCount = Math.max(1, info.sectionCount());
  if (pos.sectionIndex >= secCount) { pos.sectionIndex = secCount - 1; changed = true; }
  if (pos.sectionIndex < 0) { pos.sectionIndex = 0; changed = true; }
  const paraCount = Math.max(1, info.paragraphCount(pos.sectionIndex));
  if (pos.paragraphIndex >= paraCount) {
    pos.paragraphIndex = paraCount - 1;
    pos.charOffset = info.paragraphLength(pos.sectionIndex, pos.paragraphIndex);
    changed = true;
  }
  if (pos.paragraphIndex < 0) { pos.paragraphIndex = 0; pos.charOffset = 0; changed = true; }
  const len = info.paragraphLength(pos.sectionIndex, pos.paragraphIndex);
  if (pos.charOffset > len) { pos.charOffset = len; changed = true; }
  if (pos.charOffset < 0) { pos.charOffset = 0; changed = true; }
  return changed;
}

// ─── 내 미확인 호출의 위치 인자 고치기 ─────────────────────────

/** 위치 인자가 어디 있는가(인덱스) */
type CallShape =
  | { kind: 'pos'; para: 1; off: 2 }
  | { kind: 'count'; para: 1; off: 2; count: 3 }
  | { kind: 'range'; para: 1; start: 2; end: 3 }
  | { kind: 'range2'; p1: 1; o1: 2; p2: 3; o2: 4 }
  | { kind: 'para' };

const POS: CallShape = { kind: 'pos', para: 1, off: 2 };
const COUNT: CallShape = { kind: 'count', para: 1, off: 2, count: 3 };
const RANGE: CallShape = { kind: 'range', para: 1, start: 2, end: 3 };
const RANGE2: CallShape = { kind: 'range2', p1: 1, o1: 2, p2: 3, o2: 4 };

const CALL_SHAPES: Record<string, CallShape> = {
  insertText: POS, insertTextLogical: POS, splitParagraph: POS, insertPageBreak: POS, insertColumnBreak: POS,
  deleteText: COUNT, replaceBodyTextLocal: COUNT,
  applyCharFormat: RANGE, setCharShapeId: RANGE, setCharShapeRuns: RANGE,
  deleteRange: RANGE2,
};

/** 셀 안 호출들 — a[1] 이 바깥 문단(표가 든 문단) 번호다. 문단이 나뉘고 합쳐질 때만 따라 옮긴다. */
function shiftParaIndex(target: unknown[], idx: number, m: string, a: unknown[], info: ParaInfo): void {
  const sec = num(target[0]);
  const para = num(target[idx]);
  if (sec === null || para === null) return;
  const pos: MutablePos = { sectionIndex: sec, paragraphIndex: para, charOffset: 0, parentParaIndex: para };
  transformPosition(pos, m, a, info);
  target[idx] = pos.parentParaIndex;
}

function movePoint(target: unknown[], pi: number, oi: number, m: string, a: unknown[], info: ParaInfo): void {
  const sec = num(target[0]);
  const para = num(target[pi]);
  const off = num(target[oi]);
  if (sec === null || para === null || off === null) return;
  const pos: MutablePos = { sectionIndex: sec, paragraphIndex: para, charOffset: off };
  transformPosition(pos, m, a, info);
  target[pi] = pos.paragraphIndex;
  target[oi] = pos.charOffset;
}

/**
 * 남의 호출(m, a)이 실행되기 직전에, 아직 서버가 받지 않은 내 호출 target 의 위치를 그에 맞게 고친다.
 * 본문 글 편집(넣기·지우기·문단 나누기·합치기·글자 모양)은 정확히, 그 밖에 (구역, 문단, …) 로 시작하는
 * 호출은 문단 번호만 따라 옮긴다. 모르는 것은 그대로 둔다(그래도 모두 같은 문서가 된다).
 */
export function transformCallArgs(target: { m: string; a: unknown[] }, m: string, a: unknown[], info: ParaInfo): void {
  const t = target.a;
  if (num(t[0]) === null || num(a[0]) !== num(t[0])) return;
  const shape = CALL_SHAPES[target.m];
  if (!shape) {
    if (num(t[1]) !== null) shiftParaIndex(t, 1, m, a, info);
    return;
  }
  switch (shape.kind) {
    case 'pos':
      movePoint(t, 1, 2, m, a, info);
      return;
    case 'count': {
      const sec = num(t[0])!;
      const para = num(t[1]);
      const off = num(t[2]);
      const count = num(t[3]);
      if (para === null || off === null || count === null) return;
      const s: MutablePos = { sectionIndex: sec, paragraphIndex: para, charOffset: off };
      const e: MutablePos = { sectionIndex: sec, paragraphIndex: para, charOffset: off + count };
      transformPosition(s, m, a, info);
      transformPosition(e, m, a, info);
      t[1] = s.paragraphIndex;
      t[2] = s.charOffset;
      t[3] = e.paragraphIndex === s.paragraphIndex ? Math.max(0, e.charOffset - s.charOffset) : count;
      return;
    }
    case 'range': {
      const sec = num(t[0])!;
      const para = num(t[1]);
      const st = num(t[2]);
      const en = num(t[3]);
      if (para === null || st === null || en === null) return;
      const s: MutablePos = { sectionIndex: sec, paragraphIndex: para, charOffset: st };
      const e: MutablePos = { sectionIndex: sec, paragraphIndex: para, charOffset: en };
      transformPosition(s, m, a, info);
      transformPosition(e, m, a, info);
      t[1] = s.paragraphIndex;
      t[2] = s.charOffset;
      t[3] = e.paragraphIndex === s.paragraphIndex ? e.charOffset : st + (en - st);
      return;
    }
    case 'range2':
      movePoint(t, 1, 2, m, a, info);
      movePoint(t, 3, 4, m, a, info);
      return;
    default:
      return;
  }
}
