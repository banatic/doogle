import type { CommandDef, CommandServices, EditorContext } from '../types';
import { TableCellPropsDialog } from '@/ui/table-cell-props-dialog';
import { TableCreateDialog } from '@/ui/table-create-dialog';
import type { TableCreateOptions } from '@/ui/table-create-dialog';
import { CellSplitDialog } from '@/ui/cell-split-dialog';
import { CellBorderBgDialog } from '@/ui/cell-border-bg-dialog';
import { FormulaDialog } from '@/ui/formula-dialog';
import {
  planBlockCalculation,
  preflightBlockCalculationJobs,
  type BlockCalculationCellState,
  type BlockCalculationFunction,
  type BlockCalculationJob,
} from '@/command/block-calculation-plan';
import {
  TableDeleteRowColumnDialog,
  TableInsertRowColumnDialog,
  type TableDeleteRowColumnMode,
  type TableInsertRowColumnMode,
} from '@/ui/table-row-column-dialog';
import { t } from '../../i18n/index.ts';
import { showToast } from '@/ui/toast';
import { StudioCommandError } from '@/core/command-error';
import { commandFailureReason, explainCommandFailure } from '@/ui/command-failure-notice';
import { clampedCellAfterDelete } from '@/engine/table-cell-clamp';
import type { WasmBridge } from '@/core/wasm-bridge';
import type { CellPathEntry, DocumentPosition } from '@/core/types';
// [doogle] 표 안의 표·글상자 안 표는 경로 API 로 보낸다 — 평면 API 는 최외곽 표를 바꾼다.
import {
  cellInfoAtPos, cellStartPosition, expandRangeOverMerges, positionAfterTableDelete, tableOps,
  tableTargetFromPos, tableTargetFromRef,
} from '@/engine/table-target';
const inTable = (ctx: EditorContext) => ctx.inTable;
const inTableOrCellSelection = (ctx: EditorContext) => ctx.inTable || ctx.inCellSelectionMode;
const hasMultiCellSelection = (ctx: EditorContext) => ctx.hasMultiCellSelection;
// HWP/HWPX cannot persist independent per-row or per-column geometry. Keep
// commands that require that representation unavailable at command routing.
const localTableGeometryCanPersist = () => false;

type CellRange = { startRow: number; startCol: number; endRow: number; endCol: number };
type TableDimensions = { rowCount: number; colCount: number; cellCount: number };
type TableCellCommandContext = {
  ih: NonNullable<ReturnType<CommandServices['getInputHandler']>>;
  pos: ReturnType<NonNullable<ReturnType<CommandServices['getInputHandler']>>['getCursorPosition']>;
  cellInfo: ReturnType<CommandServices['wasm']['getCellInfo']>;
};

function safeTableOp(fn: () => void, label: string): void {
  try { fn(); } catch (e) {
    // [doogle] 콘솔에만 남기면 사용자에겐 무반응이다 — 엔진이 준 거절 이유를 알린다. 편집 오류 경계를 거친
    // 실패(StudioCommandError)는 경계가 되돌림·막힘을 따로 처리·보고하므로 경고로만 남긴다.
    if (e instanceof StudioCommandError) console.warn(`[table] ${label} 실패:`, commandFailureReason(e));
    else console.error(`[table] ${label} 실패:`, e);
    explainCommandFailure(label, e);
  }
}

function isTopLevelTableCellEmpty(
  wasm: CommandServices['wasm'],
  sec: number,
  ppi: number,
  ci: number,
  cellIdx: number,
): boolean {
  const paragraphCount = wasm.getCellParagraphCount(sec, ppi, ci, cellIdx);
  for (let cellParaIdx = 0; cellParaIdx < paragraphCount; cellParaIdx += 1) {
    if (wasm.getCellParagraphLength(sec, ppi, ci, cellIdx, cellParaIdx) > 0) return false;
  }
  return true;
}

function selectedBlockCalculationCells(
  wasm: CommandServices['wasm'],
  sec: number,
  ppi: number,
  ci: number,
  range: CellRange,
  dims: TableDimensions,
): BlockCalculationCellState[][] | null {
  if (range.startRow < 0 || range.startCol < 0 ||
      range.endRow >= dims.rowCount || range.endCol >= dims.colCount) return null;

  const byCoordinate = new Map<string, {
    cellIdx: number;
    rowSpan: number;
    colSpan: number;
  }>();
  for (let cellIdx = 0; cellIdx < dims.cellCount; cellIdx += 1) {
    const info = wasm.getCellInfo(sec, ppi, ci, cellIdx);
    if (!isCellInRange(info, range)) continue;
    const key = `${info.row}:${info.col}`;
    if (byCoordinate.has(key)) return null;
    byCoordinate.set(key, {
      cellIdx,
      rowSpan: info.rowSpan,
      colSpan: info.colSpan,
    });
  }

  const cells: BlockCalculationCellState[][] = [];
  for (let row = range.startRow; row <= range.endRow; row += 1) {
    const cellRow: BlockCalculationCellState[] = [];
    for (let col = range.startCol; col <= range.endCol; col += 1) {
      const cell = byCoordinate.get(`${row}:${col}`);
      // 병합 셀이 덮은 비-anchor 좌표도 여기서 빠지므로 fail-closed한다.
      if (!cell) return null;
      cellRow.push({
        empty: isTopLevelTableCellEmpty(wasm, sec, ppi, ci, cell.cellIdx),
        rowSpan: cell.rowSpan,
        colSpan: cell.colSpan,
      });
    }
    cells.push(cellRow);
  }
  return cells;
}

function hasNonRectangularCellSelection(ih: ReturnType<CommandServices['getInputHandler']>): boolean {
  return Boolean(ih?.isInCellSelectionMode?.() && ih.hasExcludedCellSelection?.());
}

function isTransposeTargetOverflowError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes('표 크기') && message.includes('초과');
}

function isCellInRange(cell: { row: number; col: number }, range: CellRange): boolean {
  return cell.row >= range.startRow && cell.row <= range.endRow &&
    cell.col >= range.startCol && cell.col <= range.endCol;
}

function stub(id: string, label: string, icon?: string, shortcut?: string): CommandDef {
  return {
    id,
    label,
    icon,
    shortcutLabel: shortcut,
    canExecute: inTable,
    execute() { /* TODO: 후속 타스크에서 구현 */ },
  };
}

function blockCalcCommand(
  id: string,
  label: string,
  func: BlockCalculationFunction,
  shortcut: string,
): CommandDef {
  return {
    id,
    label,
    shortcutLabel: shortcut,
    canExecute: inTable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getCursorPosition();
      if (pos.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return;
      try {
        const tableContext = ih.getCellTableContext();
        const range = ih.getSelectedCellRange();
        if (!tableContext || !range || !ih.isInCellSelectionMode()) return;
        const nested = (tableContext.cellPath?.length ?? 0) > 1;
        if (nested || ih.hasExcludedCellSelection()) return;

        const { sec, ppi, ci } = tableContext;
        const dims = services.wasm.getTableDimensions(sec, ppi, ci);
        const cells = selectedBlockCalculationCells(services.wasm, sec, ppi, ci, range, dims);
        if (!cells) return;
        const plan = planBlockCalculation({
          range,
          cells,
          functionName: func,
          hasExcludedCells: false,
          nested: false,
        });
        if (!plan) return;

        const evaluate = (
          wasm: CommandServices['wasm'],
          job: BlockCalculationJob,
          writeResult: boolean,
        ): { ok: boolean } => JSON.parse(wasm.evaluateTableFormula(
          sec, ppi, ci, job.targetRow, job.targetCol, job.formula, writeResult,
        ));
        const preflightOk = preflightBlockCalculationJobs(
          plan.jobs,
          (job, writeResult) => evaluate(services.wasm, job, writeResult),
        );
        if (!preflightOk) return;

        // 모든 결과를 먼저 dry-run한 뒤 하나의 snapshot에서 기록한다. write 중 예외가 나면
        // SnapshotCommand가 before snapshot으로 전체 rollback한다.
        safeTableOp(() => ih.executeOperation({
          kind: 'snapshot',
          operationType: 'tableBlockCalc',
          operation: (wasm) => {
            for (const job of plan.jobs) {
              const result = evaluate(wasm, job, true);
              if (!result.ok) throw new Error(`블록 계산 쓰기 실패: ${job.formula}`);
            }
            return pos;
          },
        }), '블록 계산');
      } catch (err) {
        console.warn(`[${id}] 블록 계산 실패:`, err);
      }
    },
  };
}

function openFormulaDialog(services: Parameters<CommandDef['execute']>[0]): void {
  const ih = services.getInputHandler();
  if (!ih) return;
  const pos = ih.getCursorPosition();
  if (pos.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return;
  // [doogle] 계산식 엔진(evaluateTableFormula)은 최상위 표만 가리킨다 — 안쪽 표에서 열면 바깥 표 값으로
  // 계산해 바깥 칸에 결과를 썼다. 경로판이 생길 때까지 막고 알린다(블록 계산 명령도 안쪽 표는 막혀 있다).
  if ((pos.cellPath?.length ?? 0) > 1) {
    showToast({ message: '표 안의 표에서는 아직 계산식을 쓸 수 없습니다.', durationMs: 2500 });
    return;
  }
  const dialog = new FormulaDialog(services.wasm, services.eventBus, {
    sec: pos.sectionIndex,
    ppi: pos.parentParaIndex,
    ci: pos.controlIndex,
    cellIndex: pos.cellIndex,
  }, services);
  dialog.show();
}

function currentTableCellContext(services: CommandServices): TableCellCommandContext | null {
  const ih = services.getInputHandler();
  if (!ih) return null;
  const pos = ih.getCursorPosition();
  if (pos.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return null;
  // [doogle] 안쪽 표면 안쪽 표의 칸 정보(평면 getCellInfo 는 바깥 칸을 돌려준다)
  const cellInfo = cellInfoAtPos(services.wasm, pos);
  return { ih, pos, cellInfo };
}

function restoreEditorFocus(ih: TableCellCommandContext['ih']): void {
  const textarea = (ih as unknown as { textarea?: HTMLTextAreaElement }).textarea;
  textarea?.focus();
}

function applyTableInsertRowColumn(
  services: CommandServices,
  mode: TableInsertRowColumnMode,
  count: number,
): void {
  const ctx = currentTableCellContext(services);
  if (!ctx) return;
  const { ih, pos, cellInfo } = ctx;
  const target = tableTargetFromPos(pos);
  if (!target) return;
  // [doogle] 합친 칸에서 아래·오른쪽 추가는 합친 범위의 끝 줄·칸 다음에 넣는다(한컴과 같다).
  const lastRow = cellInfo.row + Math.max(1, cellInfo.rowSpan || 1) - 1;
  const lastCol = cellInfo.col + Math.max(1, cellInfo.colSpan || 1) - 1;
  safeTableOp(() => ih.executeOperation({
    kind: 'snapshot',
    operationType: mode.startsWith('row') ? 'insertTableRow' : 'insertTableColumn',
    operation: (wasm) => {
      for (let i = 0; i < count; i += 1) {
        switch (mode) {
          case 'row-above': tableOps.insertRow(wasm, target, cellInfo.row, false); break;
          case 'row-below': tableOps.insertRow(wasm, target, lastRow, true); break;
          case 'col-left': tableOps.insertColumn(wasm, target, cellInfo.col, false); break;
          case 'col-right': tableOps.insertColumn(wasm, target, lastCol, true); break;
        }
      }
      // [doogle] 칸 번호는 줄 우선 순서라 위·왼쪽에 넣으면 같은 번호가 새 칸을 가리킨다 —
      // 캐럿은 원래 칸(밀려난 자리)에 둔다.
      const row = cellInfo.row + (mode === 'row-above' ? count : 0);
      const col = cellInfo.col + (mode === 'col-left' ? count : 0);
      return keepCaretInCell(cellStartPosition(wasm, target, pos, row, col), pos);
    },
  }), '줄/칸 추가');
  restoreEditorFocus(ih);
}

/** [doogle] 옮겨 간 칸 자리(`next`)에 원래 캐럿의 칸 안 문단·글자 위치를 얹는다. */
function keepCaretInCell(next: DocumentPosition | null, pos: DocumentPosition): DocumentPosition {
  if (!next) return pos;
  const lastPos = pos.cellPath?.[pos.cellPath.length - 1];
  const cellParaIndex = lastPos?.cellParaIndex ?? pos.cellParaIndex ?? 0;
  const cellPath = next.cellPath?.map((e, i, a) => (i === a.length - 1 ? { ...e, cellParaIndex } : e));
  if ((pos.cellPath?.length ?? 0) > 1) return { ...next, charOffset: pos.charOffset, cellPath };
  return { ...next, paragraphIndex: pos.paragraphIndex, charOffset: pos.charOffset, cellParaIndex, cellPath };
}


function applyTableDeleteRowColumn(
  services: CommandServices,
  mode: TableDeleteRowColumnMode,
): void {
  const ctx = currentTableCellContext(services);
  if (!ctx) return;
  const { ih, pos, cellInfo } = ctx;
  const target = tableTargetFromPos(pos);
  if (!target) return;
  safeTableOp(() => ih.executeOperation({
    kind: 'snapshot',
    operationType: mode === 'row' ? 'deleteTableRow' : 'deleteTableColumn',
    operation: (wasm) => {
      const res = mode === 'row'
        ? tableOps.deleteRow(wasm, target, cellInfo.row)
        : tableOps.deleteColumn(wasm, target, cellInfo.col);
      if (!res.ok) return pos;
      if (!target.path) {
        // 삭제 후 셀 수가 줄면 기존 cellIndex가 범위를 벗어날 수 있어 보정한다 (#1483).
        const corrected = clampedCellAfterDelete(
          wasm, pos.sectionIndex, pos.parentParaIndex!, pos.controlIndex!,
          cellInfo.row, cellInfo.col, res.rowCount, res.colCount,
          pos.cellPath,
        );
        if (!corrected) {
          // 표 소멸 → 표 밖 본문 위치로 폴백.
          return { sectionIndex: pos.sectionIndex, paragraphIndex: pos.parentParaIndex ?? 0, charOffset: 0 };
        }
        return { ...pos, charOffset: 0, ...corrected };
      }
      // [doogle] 안쪽 표: 같은 줄·칸 자리(넘치면 마지막)로, 표가 사라졌으면 바깥 칸으로.
      if (res.rowCount <= 0 || res.colCount <= 0) return positionAfterTableDelete(target, pos);
      return cellStartPosition(wasm, target, pos, cellInfo.row, cellInfo.col) ?? positionAfterTableDelete(target, pos);
    },
  }), '줄/칸 지우기');
  restoreEditorFocus(ih);
}

/**
 * [#8262] 캐럿이 있는 칸 안에 표를 만들고, 캐럿을 안쪽 표 첫 칸에 둔다.
 * 깊이 1 칸은 `cellPath` 가 없을 수 있어 평면 필드로 경로를 만든다.
 */
function createTableInCell(
  wasm: WasmBridge,
  pos: DocumentPosition,
  rows: number,
  cols: number,
  options?: TableCreateOptions,
): DocumentPosition {
  const cellPath: CellPathEntry[] = pos.cellPath?.length
    ? pos.cellPath
    : [{ controlIndex: pos.controlIndex!, cellIndex: pos.cellIndex!, cellParaIndex: pos.cellParaIndex! }];
  const result = wasm.createTableInCellByPath(pos.sectionIndex, pos.parentParaIndex!, cellPath, pos.charOffset, {
    rowCount: rows,
    colCount: cols,
    ...(options?.colWidths ? { colWidths: options.colWidths } : {}),
    ...(options?.rowHeights ? { rowHeights: options.rowHeights } : {}),
  });
  if (!result.ok) return pos;
  const [outer] = result.cellPath;
  return {
    sectionIndex: pos.sectionIndex,
    paragraphIndex: pos.paragraphIndex,
    charOffset: 0,
    parentParaIndex: pos.parentParaIndex,
    controlIndex: outer.controlIndex,
    cellIndex: outer.cellIndex,
    cellParaIndex: outer.cellParaIndex,
    cellPath: result.cellPath,
  };
}

export const tableCommands: CommandDef[] = [
  { id: 'table:create', label: t('command.table.create.label'), icon: 'icon-table',
    opensDialog: true,
    // [#8262] 표 칸 안에서도 만든다(깊이 무관). 글상자 안은 아직 받지 않는다.
    canExecute: (ctx) => ctx.hasDocument,
    execute(services, params) {
      const ih = services.getInputHandler();
      if (!ih) return;
      // [doogle] 머리말·꼬리말 편집 중에는 캐럿 문단 번호가 머리말 문단이라, 그대로 만들면 같은 번호의
      // **본문** 문단에 표가 들어갔다. 머리말·꼬리말에 표를 만드는 엔진 경로가 없으니 막고 알린다.
      if ((ih as unknown as { cursor?: { isInHeaderFooter?: () => boolean } }).cursor?.isInHeaderFooter?.()) {
        showToast({ message: '머리말·꼬리말 안에는 아직 표를 만들 수 없습니다.', durationMs: 2500 });
        return;
      }
      const pos = ih.getCursorPosition();
      if (pos.isTextBox) return;
      const inCell = pos.parentParaIndex !== undefined;
      const dialog = new TableCreateDialog();
      dialog.inlineOnly = inCell;
      dialog.onApply = (rows, cols, options?: TableCreateOptions) => {
        const ih2 = services.getInputHandler();
        if (!ih2) return;
        safeTableOp(() => ih2.executeOperation({
          kind: 'snapshot',
          operationType: 'createTable',
          operation: (wasm) => {
            if (inCell) return createTableInCell(wasm, pos, rows, cols, options);
            const result = options
              ? wasm.createTableEx({
                  sectionIdx: pos.sectionIndex,
                  paraIdx: pos.paragraphIndex,
                  charOffset: pos.charOffset,
                  rowCount: rows,
                  colCount: cols,
                  ...options,
                })
              : wasm.createTable(pos.sectionIndex, pos.paragraphIndex, pos.charOffset, rows, cols);
            if (result.ok) {
              return {
                sectionIndex: pos.sectionIndex,
                paragraphIndex: 0,
                charOffset: 0,
                parentParaIndex: result.paraIdx,
                controlIndex: result.controlIdx,
                cellIndex: 0,
                cellParaIndex: 0,
                cellPath: [{ controlIndex: result.controlIdx, cellIndex: 0, cellParaIndex: 0 }],
              };
            }
            return pos;
          },
        }), '표 만들기');
        // 대화상자 닫힘 후 편집 포커스 복원 — textarea 에 keydown 이 바인딩되어
        // 있어, 복원하지 않으면 직후 F5 등이 브라우저 기본동작으로 빠진다 (#1140)
        (ih2 as any).textarea?.focus();
      };
      dialog.show(params?.anchorEl as HTMLElement | undefined);
    },
  },
  {
    id: 'table:cell-props',
    opensDialog: true,
    label: t('command.table.cellProps.label'),
    canExecute: (ctx) => ctx.inTable || ctx.inCellSelectionMode || ctx.inTableObjectSelection,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      // [doogle] 안쪽 표면 경로를 넘긴다 — 창이 바깥 표 값을 읽고 바깥 표에 쓰지 않게.
      if (ih.isInTableObjectSelection()) {
        const ref = ih.getSelectedTableRef();
        if (!ref) return;
        const tableCtx = { sec: ref.sec, ppi: ref.ppi, ci: ref.ci, cellPath: ref.cellPath };
        const dialog = new TableCellPropsDialog(services.wasm, services.eventBus, tableCtx, 0, 'table', services);
        dialog.show();
        return;
      }

      const pos = ih.getCursorPosition();
      if (pos.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return;
      const nested = (pos.cellPath?.length ?? 0) > 1;
      const tableCtx = { sec: pos.sectionIndex, ppi: pos.parentParaIndex, ci: pos.controlIndex, cellPath: nested ? pos.cellPath : undefined };
      const cellIdx = nested ? pos.cellPath![pos.cellPath!.length - 1].cellIndex : pos.cellIndex;
      const dialog = new TableCellPropsDialog(services.wasm, services.eventBus, tableCtx, cellIdx, 'cell', services);
      dialog.show();
    },
  },
  {
    id: 'table:border-each',
    opensDialog: true,
    label: t('command.table.borderEach.registryLabel'),
    canExecute: inTable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getCursorPosition();
      if (pos.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return;
      // [doogle] 안쪽 표면 경로와 안쪽 칸 번호를 넘긴다(평면 값은 바깥 표를 가리킨다).
      const nested = (pos.cellPath?.length ?? 0) > 1;
      const tableCtx = { sec: pos.sectionIndex, ppi: pos.parentParaIndex, ci: pos.controlIndex, cellPath: nested ? pos.cellPath : undefined };
      const cellIdx = nested ? pos.cellPath![pos.cellPath!.length - 1].cellIndex : pos.cellIndex;
      const selectionRange = ih.isInCellSelectionMode?.() ? ih.getSelectedCellRange?.() ?? null : null;
      const dialog = new CellBorderBgDialog(
        services.wasm,
        services.eventBus,
        tableCtx,
        cellIdx,
        'each',
        selectionRange,
        services,
      );
      dialog.show();
    },
  },
  {
    id: 'table:border-one',
    opensDialog: true,
    label: t('command.table.borderOne.registryLabel'),
    canExecute: hasMultiCellSelection,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      if (!ih.hasMultiCellSelection()) return;
      const pos = ih.getCursorPosition();
      if (pos.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return;
      const nested = (pos.cellPath?.length ?? 0) > 1;
      const tableCtx = { sec: pos.sectionIndex, ppi: pos.parentParaIndex, ci: pos.controlIndex, cellPath: nested ? pos.cellPath : undefined };
      const cellIdx = nested ? pos.cellPath![pos.cellPath!.length - 1].cellIndex : pos.cellIndex;
      const dialog = new CellBorderBgDialog(
        services.wasm,
        services.eventBus,
        tableCtx,
        cellIdx,
        'asOne',
        ih.getSelectedCellRange(),
        services,
      );
      dialog.show();
    },
  },
  {
    id: 'table:insert-row-col',
    opensDialog: true,
    label: t('command.table.insertRowCol.label'),
    shortcutLabel: 'Alt+Enter',
    canExecute: inTable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const dialog = new TableInsertRowColumnDialog();
      dialog.onApply = ({ mode, count }) => applyTableInsertRowColumn(services, mode, count);
      dialog.afterClose = () => restoreEditorFocus(ih);
      dialog.show();
    },
  },
  {
    id: 'table:delete-row-col',
    opensDialog: true,
    label: t('command.table.deleteRowCol.label'),
    shortcutLabel: 'Alt+Delete',
    canExecute: inTable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const dialog = new TableDeleteRowColumnDialog();
      dialog.onApply = ({ mode }) => applyTableDeleteRowColumn(services, mode);
      dialog.afterClose = () => restoreEditorFocus(ih);
      dialog.show();
    },
  },
  // [doogle] 리본·메뉴의 한 줄/한 칸 명령은 줄·칸 추가/지우기 창과 같은 길로 보낸다 —
  // 안쪽 표 경로·합친 칸 끝 줄·지운 뒤 캐럿 보정(#1483)을 한 곳에서 다룬다.
  // (예전에는 평면 API 를 따로 불러 안쪽 표에서 바깥 표가 바뀌고, 마지막 줄을 지우면 캐럿이 없는 칸을 가리켰다.)
  {
    id: 'table:insert-row-above',
    label: t('command.table.insertRowAbove.registryLabel'),
    canExecute: inTable,
    execute(services) { applyTableInsertRowColumn(services, 'row-above', 1); },
  },
  {
    id: 'table:insert-row-below',
    label: t('command.table.insertRowBelow.registryLabel'),
    canExecute: inTable,
    execute(services) { applyTableInsertRowColumn(services, 'row-below', 1); },
  },
  {
    id: 'table:insert-col-left',
    label: t('command.table.insertColLeft.registryLabel'),
    canExecute: inTable,
    execute(services) { applyTableInsertRowColumn(services, 'col-left', 1); },
  },
  {
    id: 'table:insert-col-right',
    label: t('command.table.insertColRight.registryLabel'),
    canExecute: inTable,
    execute(services) { applyTableInsertRowColumn(services, 'col-right', 1); },
  },
  {
    id: 'table:delete-row',
    label: t('command.table.deleteRow.registryLabel'),
    canExecute: inTable,
    execute(services) { applyTableDeleteRowColumn(services, 'row'); },
  },
  {
    id: 'table:delete-col',
    label: t('command.table.deleteCol.registryLabel'),
    canExecute: inTable,
    execute(services) { applyTableDeleteRowColumn(services, 'col'); },
  },
  {
    id: 'table:cell-split',
    opensDialog: true,
    label: t('command.table.cellSplit.label'),
    shortcutLabel: 'S',
    canExecute: inTable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getCursorPosition();
      if (pos.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return;

      // F5 셀 선택 모드: 범위 선택 여부 확인
      const range = ih.getSelectedCellRange?.();
      const tableCtx = ih.getCellTableContext?.();
      const isMultiCell = range && tableCtx &&
        (range.startRow !== range.endRow || range.startCol !== range.endCol);

      // [doogle] 안쪽 표면 안쪽 표의 칸·경로 API 로 나눈다(평면 API 는 바깥 표를 나눈다).
      const cellInfo = cellInfoAtPos(services.wasm, pos);
      const target = tableTargetFromPos(pos)!;
      const isMerged = !isMultiCell && (cellInfo.rowSpan > 1 || cellInfo.colSpan > 1);

      const dialog = new CellSplitDialog(isMerged);
      dialog.onApply = (nRows, mCols, equalHeight, mergeFirst) => {
        const ih2 = services.getInputHandler();
        if (!ih2) return;
        safeTableOp(() => ih2.executeOperation({
          kind: 'snapshot',
          operationType: 'splitTableCell',
          operation: (wasm) => {
            if (isMultiCell && range && tableCtx && !target.path) {
              wasm.splitTableCellsInRange(
                tableCtx.sec, tableCtx.ppi, tableCtx.ci,
                range.startRow, range.startCol, range.endRow, range.endCol,
                nRows, mCols, equalHeight,
              );
            } else if (isMultiCell && range) {
              // [doogle] 안쪽 표 범위 나누기: 범위 안 칸(앵커)을 오른쪽 아래부터 하나씩 나눈다 —
              // 나누면 그 오른쪽·아래 좌표만 밀리므로 아직 나누지 않은 왼쪽 위 칸 좌표는 그대로다.
              const anchors = tableOps.bboxes(wasm, target)
                .filter((b) => b.row >= range.startRow && b.row <= range.endRow
                  && b.col >= range.startCol && b.col <= range.endCol)
                .filter((b, i, a) => a.findIndex((x) => x.cellIdx === b.cellIdx) === i)
                .sort((a, b) => (b.row - a.row) || (b.col - a.col));
              for (const b of anchors) tableOps.splitInto(wasm, target, b.row, b.col, nRows, mCols, equalHeight, false);
            } else {
              tableOps.splitInto(wasm, target, cellInfo.row, cellInfo.col, nRows, mCols, equalHeight, mergeFirst);
            }
            // [doogle] 나눈 뒤 칸 번호가 밀리므로 캐럿은 나눈 첫 칸 처음에 둔다.
            const row = isMultiCell && range ? range.startRow : cellInfo.row;
            const col = isMultiCell && range ? range.startCol : cellInfo.col;
            return cellStartPosition(wasm, target, pos, row, col) ?? pos;
          },
        }), '셀 나누기');
        if (isMultiCell) ih2.exitCellSelectionMode?.();
        // 대화상자 닫힘 후 편집 포커스 복원 (#1140 — 표 만들기와 동일 결함)
        (ih2 as any).textarea?.focus();
      };
      dialog.show();
    },
  },
  {
    id: 'table:cell-merge',
    label: t('command.table.cellMerge.label'),
    shortcutLabel: 'M',
    canExecute: (ctx) => ctx.inCellSelectionMode,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const range = ih.getSelectedCellRange();
      const tableCtx = ih.getCellTableContext();
      if (!range || !tableCtx) return;
      if (range.startRow === range.endRow && range.startCol === range.endCol) return;
      safeTableOp(() => ih.executeOperation({
        kind: 'snapshot',
        operationType: 'mergeTableCells',
        operation: (wasm) => {
          // [doogle] 안쪽 표는 경로 API 로 합친다. 합친 뒤 칸 번호가 줄어드니 캐럿은 합친 칸 처음에 둔다.
          const target = tableTargetFromRef(tableCtx);
          const r = expandRangeOverMerges(wasm, target, range);
          tableOps.merge(wasm, target, r.startRow, r.startCol, r.endRow, r.endCol);
          const pos = ih.getCursorPosition();
          return cellStartPosition(wasm, target, pos, r.startRow, r.startCol) ?? pos;
        },
      }), '셀 합치기');
      ih.exitCellSelectionMode();
    },
  },
  {
    id: 'table:transpose-copy',
    label: t('command.table.transposeCopy.label'),
    canExecute: (ctx) => ctx.inCellSelectionMode,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const range = ih.getSelectedCellRange?.();
      const tableCtx = ih.getCellTableContext?.();
      if (!range || !tableCtx) return;
      if (hasNonRectangularCellSelection(ih)) return;
      if (tableCtx.cellPath && tableCtx.cellPath.length > 1) return;

      safeTableOp(() => {
        services.wasm.copyTableCellsTransposed(
          tableCtx.sec,
          tableCtx.ppi,
          tableCtx.ci,
          range.startRow,
          range.startCol,
          range.endRow,
          range.endCol,
        );
      }, '행/열 바꿈 복사');
      restoreEditorFocus(ih);
    },
  },
  {
    id: 'table:transpose-paste',
    label: t('command.table.transposePaste.label'),
    canExecute: (ctx) => ctx.hasDocument && ctx.hasTableTransposeClipboard,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getCursorPosition();
      if ((pos.cellPath?.length ?? 0) > 1) return;

      safeTableOp(() => ih.executeOperation({
        kind: 'snapshot',
        operationType: 'pasteTableCellsTransposed',
        operation: (wasm) => {
          const pasteAsNewTable = (sectionIndex: number, paragraphIndex: number, charOffset: number) => {
            const result = wasm.pasteTableCellsTransposedAsTable(
              sectionIndex,
              paragraphIndex,
              charOffset,
            );
            if (result.ok && result.paraIdx !== undefined && result.controlIdx !== undefined) {
              return {
                sectionIndex,
                paragraphIndex: 0,
                charOffset: 0,
                parentParaIndex: result.paraIdx,
                controlIndex: result.controlIdx,
                cellIndex: 0,
                cellParaIndex: 0,
              };
            }
            return pos;
          };

          const selectionTableCtx = ih.isInCellSelectionMode?.() ? ih.getCellTableContext?.() : null;
          if (selectionTableCtx) {
            if ((selectionTableCtx.cellPath?.length ?? 0) > 1) return pos;
            const range = ih.getSelectedCellRange?.();
            const dims = wasm.getTableDimensions(
              selectionTableCtx.sec,
              selectionTableCtx.ppi,
              selectionTableCtx.ci,
            );
            const isWholeTable = range
              && range.startRow === 0
              && range.startCol === 0
              && range.endRow === dims.rowCount - 1
              && range.endCol === dims.colCount - 1;
            if (isWholeTable) {
              wasm.transposeTableCellsInPlace(
                selectionTableCtx.sec,
                selectionTableCtx.ppi,
                selectionTableCtx.ci,
              );
              return {
                sectionIndex: selectionTableCtx.sec,
                paragraphIndex: 0,
                charOffset: 0,
                parentParaIndex: selectionTableCtx.ppi,
                controlIndex: selectionTableCtx.ci,
                cellIndex: 0,
                cellParaIndex: 0,
              };
            }
            if (range) {
              try {
                wasm.pasteTableCellsTransposed(
                  selectionTableCtx.sec,
                  selectionTableCtx.ppi,
                  selectionTableCtx.ci,
                  range.startRow,
                  range.startCol,
                );
                return {
                  sectionIndex: selectionTableCtx.sec,
                  paragraphIndex: 0,
                  charOffset: 0,
                  parentParaIndex: selectionTableCtx.ppi,
                  controlIndex: selectionTableCtx.ci,
                  cellIndex: 0,
                  cellParaIndex: 0,
                };
              } catch (err) {
                if (!isTransposeTargetOverflowError(err)) throw err;
              }
            }
            return pasteAsNewTable(selectionTableCtx.sec, selectionTableCtx.ppi, 0);
          }

          if (pos.parentParaIndex !== undefined && pos.controlIndex !== undefined && pos.cellIndex !== undefined) {
            const cellInfo = services.wasm.getCellInfo(
              pos.sectionIndex,
              pos.parentParaIndex,
              pos.controlIndex,
              pos.cellIndex,
            );
            try {
              wasm.pasteTableCellsTransposed(
                pos.sectionIndex,
                pos.parentParaIndex,
                pos.controlIndex,
                cellInfo.row,
                cellInfo.col,
              );
            } catch (err) {
              if (!isTransposeTargetOverflowError(err)) throw err;
              return pasteAsNewTable(pos.sectionIndex, pos.parentParaIndex, 0);
            }
            return pos;
          }

          return pasteAsNewTable(pos.sectionIndex, pos.paragraphIndex, pos.charOffset);
        },
      }), '행/열 바꿈 붙여넣기');
      restoreEditorFocus(ih);
    },
  },
  {
    id: 'table:split',
    label: t('command.table.split.registryLabel'),
    shortcutLabel: 'Ctrl+M,A',
    canExecute: (ctx) => ctx.inTable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getCursorPosition();
      if (pos?.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return;
      // 중첩 표(cellPath 깊이 2+)는 flat 인덱스가 바깥 표를 가리켜 오동작한다 —
      // path 기반 API 가 생기기 전까지는 최상위 표에서만 허용.
      if ((pos.cellPath?.length ?? 0) > 1) return;
      const { sectionIndex: sec, parentParaIndex: ppi, controlIndex: ci, cellIndex } = pos;
      safeTableOp(() => {
        // Rust 쪽에서도 첫 행을 거부하지만, snapshot 을 뜬 뒤 실패하면 빈 undo
        // 항목이 남으므로 확정 실패는 executeOperation 전에 걸러낸다.
        const info = services.wasm.getCellInfo(sec, ppi, ci, cellIndex);
        if (info.row === 0) {
          console.warn('[table:split] 첫 번째 줄에서는 표 나누기를 할 수 없습니다.');
          return;
        }
        ih.executeOperation({
          kind: 'snapshot',
          operationType: 'splitTable',
          operation: (wasm) => {
            // 커서 셀(row >= 분할행)은 예외 없이 뒤 표로 옮겨지므로, 작업 전
            // 위치를 그대로 반환하면 앞 표의 범위 밖 cellIndex 가 된다
            // (redo 시에도 같은 무효 위치로 복원). 뒤 표 기준으로 재계산한다.
            const res = wasm.splitTable(sec, ppi, ci, info.row);
            const frontCells = wasm.getTableDimensions(sec, ppi, ci).cellCount;
            return {
              sectionIndex: sec,
              paragraphIndex: 0,
              charOffset: 0,
              parentParaIndex: res.backParaIdx,
              controlIndex: 0,
              cellIndex: Math.max(0, cellIndex - frontCells),
              cellParaIndex: 0,
            };
          },
        });
      }, '표 나누기');
    },
  },
  {
    // 한컴 용어는 '붙이기'(attach)지만 의미는 다음 표와의 행 병합이라
    // WASM API 는 mergeTableWithNext, 이벤트는 TablesMerged 를 쓴다.
    id: 'table:attach',
    label: t('command.table.attach.registryLabel'),
    shortcutLabel: 'Ctrl+M,Z',
    canExecute: (ctx) => ctx.inTable || ctx.inTableObjectSelection,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      // 셀 컨텍스트가 필요 없는 명령이라 표 객체 선택 상태도 지원한다
      // (table:delete 와 같은 패턴 — 테두리 클릭 진입 시 커서는 셀 밖이다).
      let sec: number, ppi: number, ci: number;
      const ref = ih.getSelectedTableRef();
      if (ref) {
        sec = ref.sec; ppi = ref.ppi; ci = ref.ci;
      } else {
        const pos = ih.getCursorPosition();
        if (pos?.parentParaIndex === undefined || pos.controlIndex === undefined) return;
        // 중첩 표(cellPath 깊이 2+)는 flat 인덱스가 바깥 표를 가리켜 오동작한다 —
        // path 기반 API 가 생기기 전까지는 최상위 표에서만 허용.
        if ((pos.cellPath?.length ?? 0) > 1) return;
        sec = pos.sectionIndex; ppi = pos.parentParaIndex; ci = pos.controlIndex;
      }
      safeTableOp(() => {
        ih.executeOperation({
          kind: 'snapshot',
          operationType: 'mergeTableWithNext',
          operation: (wasm) => {
            wasm.mergeTableWithNext(sec, ppi, ci);
            return ih.getCursorPosition()!;
          },
        });
      }, '표 붙이기');
    },
  },
  {
    id: 'table:delete',
    label: t('command.table.delete.registryLabel'),
    canExecute: (ctx) => ctx.inTable || ctx.inTableObjectSelection,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      // [doogle] 안쪽 표(경로 깊이 2+)는 경로 API 로 그 표만 지운다 — 평면 deleteTableControl 은
      // 최외곽 표를 통째로 지웠다(안쪽 표에서 '표 지우기' → 바깥 표와 내용 전부 사라짐).
      const ref = ih.getSelectedTableRef();
      if (ref) {
        const target = tableTargetFromRef(ref);
        const head = target.path?.[0];
        const base: DocumentPosition = head
          ? { sectionIndex: ref.sec, paragraphIndex: 0, charOffset: 0, parentParaIndex: ref.ppi,
              controlIndex: head.controlIndex, cellIndex: head.cellIndex, cellParaIndex: head.cellParaIndex }
          : { sectionIndex: ref.sec, paragraphIndex: ref.ppi, charOffset: 0 };
        // 지울 표의 객체 선택을 먼저 푼다 — 지운 뒤에 남으면 없는 표를 가리킨다.
        ih.exitTableObjectSelection();
        safeTableOp(() => ih.executeOperation({
          kind: 'snapshot',
          operationType: 'deleteTable',
          operation: (wasm) => {
            tableOps.deleteTable(wasm, target);
            return positionAfterTableDelete(target, base);
          },
        }), '표 지우기');
        return;
      }
      const pos = ih.getCursorPosition();
      const target = tableTargetFromPos(pos);
      if (!target) return;
      safeTableOp(() => ih.executeOperation({
        kind: 'snapshot',
        operationType: 'deleteTable',
        operation: (wasm) => {
          tableOps.deleteTable(wasm, target);
          return positionAfterTableDelete(target, pos);
        },
      }), '표 지우기');
    },
  },
  {
    id: 'table:caption-toggle',
    label: t('command.table.captionToggle.registryLabel'),
    canExecute: (ctx) => ctx.inTable || ctx.inTableObjectSelection,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      // 표 참조 획득 (표 객체 선택 또는 셀 내부)
      let sec: number, ppi: number, ci: number;
      const ref = ih.getSelectedTableRef();
      // [doogle] 안쪽 표는 평면 값이 바깥 표를 가리켜 바깥 표에 캡션이 붙었다. 엔진도 안쪽 표 캡션을
      // 지원하지 않으므로(setTablePropertiesByPath 가 거절) 막고 알린다.
      const nestedRef = (ref?.cellPath?.length ?? 0) > 1;
      if (nestedRef || (!ref && (ih.getCursorPosition().cellPath?.length ?? 0) > 1)) {
        showToast({ message: '표 안의 표에는 아직 캡션을 넣을 수 없습니다.', durationMs: 2500 });
        return;
      }
      if (ref) {
        sec = ref.sec; ppi = ref.ppi; ci = ref.ci;
      } else {
        const pos = ih.getCursorPosition();
        if (pos.parentParaIndex === undefined || pos.controlIndex === undefined) return;
        sec = pos.sectionIndex; ppi = pos.parentParaIndex; ci = pos.controlIndex;
      }
      // 현재 캡션 상태 조회
      let props: any;
      try { props = services.wasm.getTableProperties(sec, ppi, ci); } catch { return; }
      if (!props) return;
      let charOffset = 0;
      if (!props.hasCaption) {
        safeTableOp(() => ih.executeOperation({
          kind: 'snapshot',
          operationType: 'toggleTableCaption',
          operation: (wasm) => {
            const result: any = wasm.setTableProperties(sec, ppi, ci, { hasCaption: true });
            charOffset = result?.captionCharOffset ?? 3;
            return { sectionIndex: sec, paragraphIndex: ppi, charOffset: 0 };
          },
        }), '캡션 넣기');
      } else {
        try {
          const len = services.wasm.getCellParagraphLength(sec, ppi, ci, 65534, 0);
          charOffset = len;
        } catch { charOffset = 0; }
      }
      // 표 내부 편집 모드 종료 후 캡션 편집 진입
      if (ref) {
        ih.exitTableObjectSelection();
      }
      ih.enterTableCaptionEditing(sec, ppi, ci, charOffset);
    },
  },
  {
    id: 'table:cell-height-equal',
    label: t('command.table.cellHeightEqual.label'),
    shortcutLabel: 'H',
    canExecute: localTableGeometryCanPersist,
    execute() {},
  },
  {
    id: 'table:cell-width-equal',
    label: t('command.table.cellWidthEqual.label'),
    shortcutLabel: 'W',
    canExecute: localTableGeometryCanPersist,
    execute() {},
  },
  {
    id: 'table:formula',
    label: t('command.table.formula.registryLabel'),
    shortcutLabel: 'Ctrl+M,F',
    canExecute: inTable,
    execute(services) { openFormulaDialog(services); },
  },
  {
    id: 'table:block-formula',
    label: t('command.table.blockFormula.label'),
    canExecute: inTable,
    execute(services) { openFormulaDialog(services); },
  },
  blockCalcCommand('table:block-sum', t('command.table.blockSum.label'), 'SUM', 'Ctrl+Shift+S'),
  blockCalcCommand('table:block-avg', t('command.table.blockAvg.label'), 'AVERAGE', 'Ctrl+Shift+A'),
  blockCalcCommand('table:block-product', t('command.table.blockProduct.label'), 'PRODUCT', 'Ctrl+Shift+P'),
  {
    id: 'table:thousand-sep',
    label: t('command.table.thousandSep.label'),
    canExecute: inTable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getCursorPosition();
      if (pos.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return;
      const sec = pos.sectionIndex, ppi = pos.parentParaIndex, ci = pos.controlIndex, cei = pos.cellIndex;
      const cpi = pos.cellParaIndex ?? 0;
      try {
        const len = services.wasm.getCellParagraphLength(sec, ppi, ci, cei, cpi);
        if (len <= 0) return;
        const text = services.wasm.getTextInCell(sec, ppi, ci, cei, cpi, 0, len);
        const trimmed = text.trim();
        if (!trimmed) return;
        const stripped = trimmed.replace(/,/g, '');
        const numMatch = stripped.match(/^([+-]?)(\d+)(\.?\d*)$/);
        if (!numMatch) return;
        const [, sign, intPart, decPart] = numMatch;
        let result: string;
        if (trimmed.includes(',')) {
          result = sign + intPart + decPart;
        } else {
          const formatted = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
          result = sign + formatted + decPart;
        }
        if (result === text) return;
        // [#2344] delete+insert 를 하나의 snapshot 으로 원자화해 라우팅 — 미기록 시 셀 문자
        // 수가 바뀌어 후속 undo 오프셋이 오염되고 텍스트가 손상된다("1234567"→쉼표→Ctrl+Z="67").
        // 라우터가 refresh 하므로 수동 document-changed emit 은 제거.
        // [Task #2370] 종전에는 여기를 safeTableOp 으로 한 겹 더 감쌌으나, 이 문장이 바깥
        // try 의 마지막이라 바깥 catch 는 도달할 수 없었다. 관측 차이는 로그뿐이고 바깥
        // catch 의 메시지가 더 구체적이므로 한 겹만 남긴다.
        ih.executeOperation({
          kind: 'snapshot',
          operationType: 'cellNumberFormat',
          operation: (wasm) => {
            wasm.deleteTextInCell(sec, ppi, ci, cei, cpi, 0, len);
            wasm.insertTextInCell(sec, ppi, ci, cei, cpi, 0, result);
            return pos;
          },
        });
      } catch (err) {
        console.warn('[table:thousand-sep] 구분 쉼표 변환 실패:', err);
      }
    },
  },
  {
    id: 'table:decimal-add',
    label: t('command.table.decimalAdd.label'),
    canExecute: inTable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getCursorPosition();
      if (pos.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return;
      const sec = pos.sectionIndex, ppi = pos.parentParaIndex, ci = pos.controlIndex, cei = pos.cellIndex;
      const cpi = pos.cellParaIndex ?? 0;
      try {
        const len = services.wasm.getCellParagraphLength(sec, ppi, ci, cei, cpi);
        if (len <= 0) return;
        const text = services.wasm.getTextInCell(sec, ppi, ci, cei, cpi, 0, len);
        const trimmed = text.trim();
        const raw = trimmed.replace(/,/g, '');
        const match = raw.match(/^([+-]?)(\d+)(\.(\d*))?$/);
        if (!match) return;
        const [, sign, intPart, , decimals] = match;
        const newDecimals = (decimals ?? '') + '0';
        const hasCommas = trimmed.includes(',');
        const fmtInt = hasCommas ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : intPart;
        const result = sign + fmtInt + '.' + newDecimals;
        if (result === text) return;
        // [#2344] delete+insert 를 하나의 snapshot 으로 원자화해 라우팅 — 미기록 시 셀 문자
        // 수가 바뀌어 후속 undo 오프셋이 오염되고 텍스트가 손상된다("1234567"→쉼표→Ctrl+Z="67").
        // 라우터가 refresh 하므로 수동 document-changed emit 은 제거.
        // [Task #2370] 종전에는 여기를 safeTableOp 으로 한 겹 더 감쌌으나, 이 문장이 바깥
        // try 의 마지막이라 바깥 catch 는 도달할 수 없었다. 관측 차이는 로그뿐이고 바깥
        // catch 의 메시지가 더 구체적이므로 한 겹만 남긴다.
        ih.executeOperation({
          kind: 'snapshot',
          operationType: 'cellNumberFormat',
          operation: (wasm) => {
            wasm.deleteTextInCell(sec, ppi, ci, cei, cpi, 0, len);
            wasm.insertTextInCell(sec, ppi, ci, cei, cpi, 0, result);
            return pos;
          },
        });
      } catch (err) {
        console.warn('[table:decimal-add] 자릿점 넣기 실패:', err);
      }
    },
  },
  {
    id: 'table:decimal-remove',
    label: t('command.table.decimalRemove.label'),
    canExecute: inTable,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getCursorPosition();
      if (pos.parentParaIndex === undefined || pos.controlIndex === undefined || pos.cellIndex === undefined) return;
      const sec = pos.sectionIndex, ppi = pos.parentParaIndex, ci = pos.controlIndex, cei = pos.cellIndex;
      const cpi = pos.cellParaIndex ?? 0;
      try {
        const len = services.wasm.getCellParagraphLength(sec, ppi, ci, cei, cpi);
        if (len <= 0) return;
        const text = services.wasm.getTextInCell(sec, ppi, ci, cei, cpi, 0, len);
        const trimmed = text.trim();
        const raw = trimmed.replace(/,/g, '');
        const match = raw.match(/^([+-]?)(\d+)\.(\d+)$/);
        if (!match) return;
        const [, sign, intPart, decimals] = match;
        const hasCommas = trimmed.includes(',');
        const fmtInt = hasCommas ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : intPart;
        const newDecimals = decimals.slice(0, -1);
        const result = newDecimals ? sign + fmtInt + '.' + newDecimals : sign + fmtInt;
        if (result === text) return;
        // [#2344] delete+insert 를 하나의 snapshot 으로 원자화해 라우팅 — 미기록 시 셀 문자
        // 수가 바뀌어 후속 undo 오프셋이 오염되고 텍스트가 손상된다("1234567"→쉼표→Ctrl+Z="67").
        // 라우터가 refresh 하므로 수동 document-changed emit 은 제거.
        // [Task #2370] 종전에는 여기를 safeTableOp 으로 한 겹 더 감쌌으나, 이 문장이 바깥
        // try 의 마지막이라 바깥 catch 는 도달할 수 없었다. 관측 차이는 로그뿐이고 바깥
        // catch 의 메시지가 더 구체적이므로 한 겹만 남긴다.
        ih.executeOperation({
          kind: 'snapshot',
          operationType: 'cellNumberFormat',
          operation: (wasm) => {
            wasm.deleteTextInCell(sec, ppi, ci, cei, cpi, 0, len);
            wasm.insertTextInCell(sec, ppi, ci, cei, cpi, 0, result);
            return pos;
          },
        });
      } catch (err) {
        console.warn('[table:decimal-remove] 자릿점 빼기 실패:', err);
      }
    },
  },
];
