/**
 * [doogle] 표 명령이 가리키는 표.
 *
 * 최상위 표는 `(구역, 문단, 컨트롤)` 로 가리키지만, 표 안의 표·글상자 안 표(셀 경로 깊이 2+)에서는
 * 캐럿의 평면 필드(`parentParaIndex`·`controlIndex`·`cellIndex`)가 **최외곽** 개체를 가리킨다.
 * 그 값으로 평면 API(`insertTableRow` 등)를 부르면 안쪽 표가 아니라 바깥 표가 바뀐다 —
 * 안쪽 표에서 '줄 추가'가 바깥 표에 붙고, '표 지우기'가 바깥 표를 통째로 지웠다.
 *
 * 그런 표는 엔진의 경로 API(`*ByPath`)로 보낸다. 경로 규약: 마지막 항목의 `controlIndex` 가 대상 표,
 * 그 항목의 `cellIndex`·`cellParaIndex` 는 캐럿 칸(표 자체를 가리킬 때는 쓰지 않는다).
 */
import type { WasmBridge } from '@/core/wasm-bridge';
import type { CellBbox, CellInfo, CellPathEntry, DocumentPosition, TableDimensions } from '@/core/types';

export interface TableTarget {
  sec: number;
  /** 최상위 문단(표 또는 바깥 표를 품은 본문 문단) */
  ppi: number;
  /** 최상위 컨트롤(경로 표면 최외곽 개체) */
  ci: number;
  /** 경로 표(깊이 2+)면 그 경로, 최상위 표면 null */
  path: CellPathEntry[] | null;
}

/** 경로 깊이 2+ 면 그 경로를 돌려준다. */
export function nestedPath(cellPath?: readonly CellPathEntry[] | null): CellPathEntry[] | null {
  return cellPath && cellPath.length > 1 ? cellPath.map((e) => ({ ...e })) : null;
}

/** 캐럿이 있는 칸의 표. 칸 안이 아니면 null. */
export function tableTargetFromPos(pos: DocumentPosition): TableTarget | null {
  if (pos.parentParaIndex === undefined || pos.controlIndex === undefined) return null;
  return { sec: pos.sectionIndex, ppi: pos.parentParaIndex, ci: pos.controlIndex, path: nestedPath(pos.cellPath) };
}

/** 표 객체 선택·칸 선택 문맥(`{sec, ppi, ci, cellPath?}`)의 표. */
export function tableTargetFromRef(ref: { sec: number; ppi: number; ci: number; cellPath?: CellPathEntry[] }): TableTarget {
  return { sec: ref.sec, ppi: ref.ppi, ci: ref.ci, path: nestedPath(ref.cellPath) };
}

function pathJson(t: TableTarget): string {
  return JSON.stringify(t.path);
}

/** 캐럿 칸의 줄·칸 정보. 경로 표면 안쪽 표의 칸이다. */
export function cellInfoAtPos(wasm: WasmBridge, pos: DocumentPosition): CellInfo {
  const path = nestedPath(pos.cellPath);
  if (path) return wasm.getCellInfoByPath(pos.sectionIndex, pos.parentParaIndex!, JSON.stringify(path));
  return wasm.getCellInfo(pos.sectionIndex, pos.parentParaIndex!, pos.controlIndex!, pos.cellIndex!);
}

export const tableOps = {
  dims(wasm: WasmBridge, t: TableTarget): TableDimensions {
    return t.path ? wasm.getTableDimensionsByPath(t.sec, t.ppi, pathJson(t)) : wasm.getTableDimensions(t.sec, t.ppi, t.ci);
  },
  bboxes(wasm: WasmBridge, t: TableTarget): CellBbox[] {
    return t.path ? wasm.getTableCellBboxesByPath(t.sec, t.ppi, pathJson(t)) : wasm.getTableCellBboxes(t.sec, t.ppi, t.ci);
  },
  insertRow(wasm: WasmBridge, t: TableTarget, row: number, below: boolean) {
    return t.path
      ? wasm.insertTableRowByPath(t.sec, t.ppi, pathJson(t), row, below)
      : wasm.insertTableRow(t.sec, t.ppi, t.ci, row, below);
  },
  insertColumn(wasm: WasmBridge, t: TableTarget, col: number, right: boolean) {
    return t.path
      ? wasm.insertTableColumnByPath(t.sec, t.ppi, pathJson(t), col, right)
      : wasm.insertTableColumn(t.sec, t.ppi, t.ci, col, right);
  },
  deleteRow(wasm: WasmBridge, t: TableTarget, row: number) {
    return t.path
      ? wasm.deleteTableRowByPath(t.sec, t.ppi, pathJson(t), row)
      : wasm.deleteTableRow(t.sec, t.ppi, t.ci, row);
  },
  deleteColumn(wasm: WasmBridge, t: TableTarget, col: number) {
    return t.path
      ? wasm.deleteTableColumnByPath(t.sec, t.ppi, pathJson(t), col)
      : wasm.deleteTableColumn(t.sec, t.ppi, t.ci, col);
  },
  merge(wasm: WasmBridge, t: TableTarget, r1: number, c1: number, r2: number, c2: number) {
    return t.path
      ? wasm.mergeTableCellsByPath(t.sec, t.ppi, pathJson(t), r1, c1, r2, c2)
      : wasm.mergeTableCells(t.sec, t.ppi, t.ci, r1, c1, r2, c2);
  },
  splitInto(
    wasm: WasmBridge, t: TableTarget, row: number, col: number,
    nRows: number, mCols: number, equalHeight: boolean, mergeFirst: boolean,
  ) {
    return t.path
      ? wasm.splitTableCellIntoByPath(t.sec, t.ppi, pathJson(t), row, col, nRows, mCols, equalHeight, mergeFirst)
      : wasm.splitTableCellInto(t.sec, t.ppi, t.ci, row, col, nRows, mCols, equalHeight, mergeFirst);
  },
  deleteTable(wasm: WasmBridge, t: TableTarget): void {
    if (t.path) wasm.deleteTableByPath(t.sec, t.ppi, pathJson(t));
    else wasm.deleteTableControl(t.sec, t.ppi, t.ci);
  },
};

/**
 * 표 `t` 에서 (row, col) 을 덮는 칸의 처음 자리. 줄·칸 수를 넘으면 마지막 줄·칸으로 당긴다.
 * 표가 사라졌으면(줄·칸 0) null.
 */
export function cellStartPosition(
  wasm: WasmBridge, t: TableTarget, base: DocumentPosition, row: number, col: number,
): DocumentPosition | null {
  const dims = tableOps.dims(wasm, t);
  if (dims.rowCount <= 0 || dims.colCount <= 0) return null;
  const r = Math.max(0, Math.min(row, dims.rowCount - 1));
  const c = Math.max(0, Math.min(col, dims.colCount - 1));
  // 칸 사각형(getTableCellBboxes)은 표 조판·쪽 배치를 다시 계산해 큰 칸·중첩 표에서 수 초 걸린다 —
  // 칸을 찾는 데는 줄·칸 정보만 있으면 된다.
  let cellIndex = 0;
  for (let i = 0; i < dims.cellCount; i++) {
    const b = t.path
      ? wasm.getCellInfoByPath(t.sec, t.ppi, JSON.stringify([...t.path.slice(0, -1), { ...t.path[t.path.length - 1], cellIndex: i, cellParaIndex: 0 }]))
      : wasm.getCellInfo(t.sec, t.ppi, t.ci, i);
    if (r >= b.row && r < b.row + b.rowSpan && c >= b.col && c < b.col + b.colSpan) { cellIndex = i; break; }
  }
  if (t.path) {
    const last = t.path[t.path.length - 1];
    return {
      ...base,
      charOffset: 0,
      cellPath: [...t.path.slice(0, -1), { ...last, cellIndex, cellParaIndex: 0 }],
    };
  }
  return {
    sectionIndex: t.sec,
    paragraphIndex: 0,
    charOffset: 0,
    parentParaIndex: t.ppi,
    controlIndex: t.ci,
    cellIndex,
    cellParaIndex: 0,
    cellPath: [{ controlIndex: t.ci, cellIndex, cellParaIndex: 0 }],
  };
}

/** 표를 지운 뒤 캐럿 자리 — 경로 표면 그 표를 품은 바깥 칸, 최상위 표면 표가 있던 본문 문단. */
export function positionAfterTableDelete(t: TableTarget, base: DocumentPosition): DocumentPosition {
  if (t.path) {
    const outer = t.path.slice(0, -1);
    const host = outer[outer.length - 1];
    if (outer.length === 1) {
      return {
        ...base,
        charOffset: 0,
        parentParaIndex: t.ppi,
        controlIndex: host.controlIndex,
        cellIndex: host.cellIndex,
        cellParaIndex: host.cellParaIndex,
        cellPath: outer.map((e) => ({ ...e })),
      };
    }
    return { ...base, charOffset: 0, cellPath: outer.map((e) => ({ ...e })) };
  }
  return { sectionIndex: t.sec, paragraphIndex: t.ppi, charOffset: 0 };
}

/**
 * [doogle] 칸 범위를 걸친 합친 칸까지 다 덮도록 넓힌다(한컴의 칸 블록과 같다).
 * 합친 칸을 반만 걸친 범위로 합치기를 부르면 엔진이 "셀 … 이 병합 범위를 벗어납니다"로 거절해
 * 아무 일도 일어나지 않았다(무작위 조작 시험 시드 11).
 */
export function expandRangeOverMerges(
  wasm: WasmBridge, t: TableTarget,
  range: { startRow: number; startCol: number; endRow: number; endCol: number },
): { startRow: number; startCol: number; endRow: number; endCol: number } {
  const { cellCount } = tableOps.dims(wasm, t);
  const infos: Array<{ row: number; col: number; rowSpan: number; colSpan: number }> = [];
  for (let i = 0; i < cellCount; i++) {
    infos.push(t.path
      ? wasm.getCellInfoByPath(t.sec, t.ppi, JSON.stringify([...t.path.slice(0, -1), { ...t.path[t.path.length - 1], cellIndex: i, cellParaIndex: 0 }]))
      : wasm.getCellInfo(t.sec, t.ppi, t.ci, i));
  }
  const r = { ...range };
  for (let changed = true; changed;) {
    changed = false;
    for (const c of infos) {
      const er = c.row + Math.max(1, c.rowSpan) - 1;
      const ec = c.col + Math.max(1, c.colSpan) - 1;
      const overlaps = c.row <= r.endRow && er >= r.startRow && c.col <= r.endCol && ec >= r.startCol;
      if (!overlaps) continue;
      if (c.row < r.startRow) { r.startRow = c.row; changed = true; }
      if (c.col < r.startCol) { r.startCol = c.col; changed = true; }
      if (er > r.endRow) { r.endRow = er; changed = true; }
      if (ec > r.endCol) { r.endCol = ec; changed = true; }
    }
  }
  return r;
}
