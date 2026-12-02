/**
 * [doogle] F5 칸 블록 복사·잘라내기·붙여 넣기 (글자만).
 *
 * 예전에는 칸 블록에서 Ctrl+C/X 를 누르면 블록이 풀리고 아무것도 복사되지 않아, 이어서 Ctrl+V 를 누르면
 * 클립보드에 남아 있던 **묵은 내용**이 캐럿 칸에 붙었다(Ctrl+X 는 지우지도 않았다). 엔진에는 칸 범위를
 * 복사하는 API 가 없어, 여기서 칸마다 글자를 읽어 내부 버퍼와 시스템 클립보드(탭으로 나눈 글)에 담고,
 * 붙일 때 한컴처럼 캐럿 칸부터 칸 단위로 덮어쓴다. 서식·칸 속성·안쪽 개체는 옮기지 않는다(글자만).
 *
 * 모든 칸 주소는 경로 API(`*ByPath`)로 다룬다 — 최상위 표도 길이 1 경로다.
 */
import type { WasmBridge } from '@/core/wasm-bridge';
import type { CellPathEntry, DocumentPosition } from '@/core/types';

export interface CellBlockClip {
  /** 시스템 클립보드 HTML 에 심는 표시 — 이 표시가 있어야 내부 버퍼를 쓴다 */
  token: string;
  /** 줄마다 칸 글자(칸 안 문단은 \n). 합친 칸에 덮인 자리는 null */
  rows: Array<Array<string | null>>;
}

let current: CellBlockClip | null = null;

export function currentCellBlockClip(): CellBlockClip | null { return current; }

type TableCtx = { sec: number; ppi: number; ci: number; cellPath?: CellPathEntry[] };
type Range = { startRow: number; startCol: number; endRow: number; endCol: number };

/** 표를 가리키는 경로(최상위 표면 길이 1)에서 칸 하나를 가리키는 경로. */
function cellPathOf(ctx: TableCtx, cellIndex: number, cellParaIndex = 0): CellPathEntry[] {
  const base = ctx.cellPath && ctx.cellPath.length > 0
    ? ctx.cellPath
    : [{ controlIndex: ctx.ci, cellIndex: 0, cellParaIndex: 0 }];
  const last = base[base.length - 1];
  return [...base.slice(0, -1), { ...last, cellIndex, cellParaIndex }];
}

function plainText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  if (raw.startsWith('{')) {
    try { return String(JSON.parse(raw).text ?? ''); } catch { return raw; }
  }
  return raw;
}

function cellInfos(wasm: WasmBridge, ctx: TableCtx) {
  const dims = wasm.getTableDimensionsByPath(ctx.sec, ctx.ppi, JSON.stringify(cellPathOf(ctx, 0)));
  const infos: Array<{ cellIdx: number; row: number; col: number; rowSpan: number; colSpan: number }> = [];
  for (let i = 0; i < dims.cellCount; i++) {
    const info = wasm.getCellInfoByPath(ctx.sec, ctx.ppi, JSON.stringify(cellPathOf(ctx, i)));
    infos.push({ cellIdx: i, ...info });
  }
  return { dims, infos };
}

function readCellText(wasm: WasmBridge, ctx: TableCtx, cellIdx: number): string {
  const n = wasm.getCellParagraphCountByPath(ctx.sec, ctx.ppi, JSON.stringify(cellPathOf(ctx, cellIdx)));
  const paras: string[] = [];
  for (let k = 0; k < n; k++) {
    const pj = JSON.stringify(cellPathOf(ctx, cellIdx, k));
    const len = wasm.getCellParagraphLengthByPath(ctx.sec, ctx.ppi, pj);
    paras.push(len > 0 ? plainText(wasm.getTextInCellByPath(ctx.sec, ctx.ppi, pj, 0, len)) : '');
  }
  return paras.join('\n');
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 칸 블록을 읽어 내부 버퍼에 담고, 시스템 클립보드에 쓸 글·HTML 을 돌려준다. */
export function copyCellBlock(wasm: WasmBridge, ctx: TableCtx, range: Range, token: string): { text: string; html: string } {
  const { infos } = cellInfos(wasm, ctx);
  const rows: Array<Array<string | null>> = [];
  for (let r = range.startRow; r <= range.endRow; r++) {
    const row: Array<string | null> = [];
    for (let c = range.startCol; c <= range.endCol; c++) {
      const anchor = infos.find((x) => x.row === r && x.col === c);
      row.push(anchor ? readCellText(wasm, ctx, anchor.cellIdx) : null);
    }
    rows.push(row);
  }
  current = { token, rows };
  const text = rows.map((row) => row.map((x) => (x ?? '').replace(/\n/g, ' ')).join('\t')).join('\r\n');
  const html = `<table>${rows.map((row) => `<tr>${row.map((x) => `<td>${escapeHtml(x ?? '').replace(/\n/g, '<br>')}</td>`).join('')}</tr>`).join('')}</table>`;
  return { text, html };
}

/** 칸 하나의 내용을 글 `text`(문단은 \n)로 바꾼다. */
function replaceCellText(wasm: WasmBridge, ctx: TableCtx, cellIdx: number, text: string): void {
  const head = JSON.stringify(cellPathOf(ctx, cellIdx));
  const paraCount = wasm.getCellParagraphCountByPath(ctx.sec, ctx.ppi, head);
  const lastPara = Math.max(0, paraCount - 1);
  const lastLen = wasm.getCellParagraphLengthByPath(ctx.sec, ctx.ppi, JSON.stringify(cellPathOf(ctx, cellIdx, lastPara)));
  if (paraCount > 1 || lastLen > 0) {
    wasm.deleteRangeInCellByPath(ctx.sec, ctx.ppi, head, 0, 0, lastPara, lastLen);
  }
  const lines = text.split('\n');
  for (let k = 0; k < lines.length; k++) {
    const pj = JSON.stringify(cellPathOf(ctx, cellIdx, k));
    if (lines[k]) wasm.insertTextInCellByPath(ctx.sec, ctx.ppi, pj, 0, lines[k]);
    if (k < lines.length - 1) {
      const len = wasm.getCellParagraphLengthByPath(ctx.sec, ctx.ppi, pj);
      wasm.splitParagraphInCellByPath(ctx.sec, ctx.ppi, pj, len);
    }
  }
}

/**
 * 내부 버퍼의 칸 블록을 (row, col) 칸부터 덮어쓴다. 표 밖으로 넘치는 부분은 버린다.
 * 합친 칸에 덮인 자리는 건너뛴다. 붙인 뒤 캐럿 자리를 돌려준다.
 */
export function pasteCellBlock(
  wasm: WasmBridge, ctx: TableCtx, clip: CellBlockClip, row: number, col: number, base: DocumentPosition,
): DocumentPosition {
  const { dims, infos } = cellInfos(wasm, ctx);
  for (let i = 0; i < clip.rows.length; i++) {
    for (let j = 0; j < clip.rows[i].length; j++) {
      const value = clip.rows[i][j];
      if (value === null) continue;
      const r = row + i; const c = col + j;
      if (r >= dims.rowCount || c >= dims.colCount) continue;
      const anchor = infos.find((x) => x.row === r && x.col === c);
      if (!anchor) continue;
      replaceCellText(wasm, ctx, anchor.cellIdx, value);
    }
  }
  const first = infos.find((x) => x.row === row && x.col === col);
  if (!first) return base;
  const path = cellPathOf(ctx, first.cellIdx);
  if ((ctx.cellPath?.length ?? 0) > 1) return { ...base, charOffset: 0, cellPath: path };
  return { ...base, paragraphIndex: 0, charOffset: 0, cellIndex: first.cellIdx, cellParaIndex: 0, cellPath: path };
}
