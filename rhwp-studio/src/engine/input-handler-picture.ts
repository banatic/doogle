/** input-handler picture/shape methods — extracted from InputHandler class */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { MovePictureCommand, MoveShapeCommand, ResizeObjectCommand, detachConnectorForMove } from './command';
import type { ConnectorSubjects } from './command';
import type { ObjectResizeTarget } from './command';
import { PictureResizeJournal } from './picture-resize-journal';
import { computeArrowResize, MIN_SIZE_HWP, type ArrowKey } from './picture-resize';
import { computeRotationRecord } from './object-drag-record';
import {
  exactSelectedControlLayoutPages,
  isMasterPageDecoration,
  isNestedCellDescendantOfControl,
  isSupportedPictureControl,
  isSupportedControlInMode,
  isLineControlHit,
  lineControlReference,
} from './picture-hit-policy';
import { clearObjectEditingPage, summarizeObjectSelection } from './object-selection-page';
import type { CellPathLike } from '@/core/types';
import { showToast } from '@/ui/toast';
import { explainCommandFailure } from '@/ui/command-failure-notice';
import { imageBytesForDocument } from '@/core/image-for-document';

type PictureObjectRef = {
  sec: number;
  ppi: number;
  ci: number;
  type: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole';
  cellIdx?: number;
  cellParaIdx?: number;
  outerTableControlIdx?: number;
  cellPath?: CellPathLike;
  noteRef?: any;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  headerFooter?: { kind: 'header' | 'footer'; outerParaIdx: number; outerControlIdx: number };
  /** [Task #2230] 그림 미지정 placeholder — 더블클릭 시 그림 지정 진입. */
  missing?: boolean;
  pageIndex?: number;
};

/**
 * [doogle] 화면에서 움직인 양(dPos)과 크기 변화(dSize) → 저장 오프셋의 변화량(모두 HWPUNIT).
 *
 * 개체 위치는 정렬에 따라 오프셋을 재는 기준점이 다르다(Rust `shape_layout` 의 배치 식):
 *   왼쪽/위:    x = 기준 + 오프셋
 *   가운데:     x = 기준 + (기준폭 - 폭)/2 + 오프셋
 *   오른쪽/아래(바깥): x = 기준 + 기준폭 - 폭 - 오프셋
 * 종전에는 정렬과 상관없이 오프셋에 화면 이동량을 그대로 더해, 오른쪽·아래 정렬 그림을 끌면 반대쪽으로 움직였고
 * 크기를 바꾸면 반대쪽 모서리가 따라 움직였다.
 */
export function offsetDeltaForAlign(align: unknown, dPos: number, dSize = 0): number {
  switch (align) {
    case 'Center': return Math.round(dPos + dSize / 2);
    case 'Right': case 'Bottom': case 'Outside': return -Math.round(dPos + dSize);
    default: return Math.round(dPos);
  }
}

function hasCellPath(ref: { cellPath?: CellPathLike } | null | undefined): ref is { cellPath: CellPathLike } {
  return Array.isArray(ref?.cellPath) && ref.cellPath.length > 0;
}

function cellPathEntryKey(entry: any): string {
  const control = entry?.controlIndex ?? entry?.controlIdx ?? 0;
  const cell = entry?.cellIndex ?? entry?.cellIdx ?? 0;
  const para = entry?.cellParaIndex ?? entry?.cellParaIdx ?? 0;
  return `${control}:${cell}:${para}`;
}

function sameCellPath(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((entry, idx) => cellPathEntryKey(entry) === cellPathEntryKey((b as any[])[idx]));
}

function matchesControlRef(ctrl: any, ref: PictureObjectRef, layoutType: string): boolean {
  if (ctrl.type !== layoutType ||
      ctrl.secIdx !== ref.sec ||
      ctrl.paraIdx !== ref.ppi ||
      ctrl.controlIdx !== ref.ci) {
    return false;
  }
  if (hasCellPath(ref)) {
    return sameCellPath(ctrl.cellPath, ref.cellPath);
  }
  if (Array.isArray(ctrl.cellPath) && ctrl.cellPath.length > 0 &&
      ref.cellIdx === undefined && ref.cellParaIdx === undefined) {
    return false;
  }
  return true;
}

function syncOleObjectCaret(this: any, ref: PictureObjectRef, zoom: number): void {
  if (ref.type !== 'ole' || ref.cellPath || ref.noteRef || ref.headerFooter) return;
  try {
    const rect = this.wasm.getCursorRect(ref.sec, ref.ppi, 0);
    if (rect) this.caret.show(rect, zoom);
    scheduleOleSelectionLayerStabilize.call(this, ref);
  } catch (err) {
    console.warn('[InputHandler] OLE 캐럿 표시 실패:', err);
  }
}

function scheduleOleSelectionLayerStabilize(this: any, ref: PictureObjectRef): void {
  const key = `${ref.sec}:${ref.ppi}:${ref.ci}`;
  if (this._oleSelectionLayerStabilizeKey === key) return;
  this._oleSelectionLayerStabilizeKey = key;
  const stabilize = (finalPass: boolean) => {
    try {
      const current = this.cursor.getSelectedPictureRef?.();
      const stillSelected = current?.type === 'ole' &&
        current.sec === ref.sec &&
        current.ppi === ref.ppi &&
        current.ci === ref.ci;
      if (stillSelected && !this.pictureObjectRenderer?.layer?.parentElement) {
        this.renderPictureObjectSelection();
      }
    } finally {
      if (finalPass && this._oleSelectionLayerStabilizeKey === key) {
        this._oleSelectionLayerStabilizeKey = undefined;
      }
    }
  };
  window.setTimeout(() => stabilize(false), 80);
  window.setTimeout(() => stabilize(false), 240);
  window.setTimeout(() => stabilize(true), 500);
}

/**
 * [Task #1280 v2, #4334] 렌더 정렬키 (plane, zOrder, stableIndex). Rust
 * `paper_node_sort_key`(layout.rs)와 단일 진실 원천. 사전식으로 클수록 위(최상단).
 * layer 필드 부재 시 렌더 폴백 (plane=2, z=0, stable=[])과 동일하게 처리한다.
 *
 * [#4334] `stableIndex` 는 더 이상 스칼라가 아니다 — `next_id()` 카운터도, layer 유무에
 * 따라 서로 다른 자릿수 공간을 쓰던 패킹된 u32도 아니고, 문서 경로(정수 배열,
 * `[secIdx, paraIdx, ...셀 경로, controlIdx]`, `doc_path_for_node`)를 그대로 받는다.
 * layer 있는 노드와 없는 노드가 이제 같은 좌표계를 공유하므로 배열 길이가 다를 수
 * 있다 — `compareLexArrays` 가 짧은 쪽을 공통 접두사로 보고 그 다음 길이로 비교한다
 * (Rust `Vec<u32>` 의 `Ord` 와 동일 의미).
 */
function controlTopKey(ctrl: any): [number, number, number[]] {
  return [ctrl.plane ?? 2, ctrl.zOrder ?? 0, ctrl.stableIndex ?? []];
}

/** [#4334] 문서 경로 배열을 사전식으로 비교한다 — 공통 접두사가 같으면 짧은 쪽이 작다. */
function compareLexArrays(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/** a가 b보다 위(최상단)인가? 정렬키 사전식 비교. 동률이면 false(기존 emit 순서 유지). */
function isAboveControl(a: any, b: any): boolean {
  const ka = controlTopKey(a);
  const kb = controlTopKey(b);
  if (ka[0] !== kb[0]) return ka[0] > kb[0];
  if (ka[1] !== kb[1]) return ka[1] > kb[1];
  return compareLexArrays(ka[2], kb[2]) > 0;
}

/** 적중한 layout 컨트롤에서 PictureObjectRef 를 구성한다(line 은 끝점 포함). */
function controlToRef(ctrl: any, pageIndex?: number): PictureObjectRef {
  if (ctrl.type === 'line') {
    return lineControlReference(ctrl, pageIndex);
  }
  return { sec: ctrl.secIdx, ppi: ctrl.paraIdx, ci: ctrl.controlIdx, type: ctrl.type,
    cellIdx: ctrl.cellIdx, cellParaIdx: ctrl.cellParaIdx, outerTableControlIdx: ctrl.outerTableControlIdx,
    cellPath: ctrl.cellPath, noteRef: ctrl.noteRef, headerFooter: ctrl.headerFooter, missing: ctrl.missing, pageIndex };
}

/**
 * [Task #2230] 그림 미지정 placeholder 에 그림 지정 — 파일 선택 후
 * assignPictureImage 커맨드를 스냅샷(Undo 지원)으로 실행한다.
 * 개체 틀 크기는 유지된다 (한컴 placeholder 는 틀에 그림을 맞춤).
 */
export function promptAssignPictureImage(this: any, ref: PictureObjectRef): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/gif,image/bmp,image/webp';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    let objectUrl = '';
    try {
      // [doogle] WebP 는 PNG 로 바꿔 담는다(core/image-for-document.ts)
      const { data, ext } = await imageBytesForDocument(file, new Uint8Array(await file.arrayBuffer()),
        file.name.split('.').pop()?.toLowerCase() || 'png');
      const img = new Image();
      objectUrl = URL.createObjectURL(file);
      await new Promise<void>((resolve, reject) => {
        img.onload = () => {
          if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
            reject(new Error('이미지 크기를 확인할 수 없습니다.'));
            return;
          }
          resolve();
        };
        img.onerror = () => reject(new Error('브라우저가 이 이미지 파일을 읽지 못했습니다.'));
        img.src = objectUrl;
      });
      const cellPathJson = hasCellPath(ref) ? JSON.stringify(ref.cellPath) : '';
      // 지정 후에는 실그림이므로 placeholder 선택 상태를 먼저 해제한다
      // (스냅샷 실행의 full refresh 가 stale 선택 표시를 남기지 않도록).
      this.cursor.exitPictureObjectSelection();
      this.pictureObjectRenderer?.clear();
      this.eventBus.emit('picture-object-selection-changed', false);
      // 스냅샷 경로의 refreshAfterOperation('full') 이 전면 재렌더를 수행한다.
      this.executeOperation({ kind: 'snapshot', operationType: 'assignPictureImage', operation: (wasm: any) => {
        wasm.assignPictureImage(
          ref.sec, ref.ppi, cellPathJson, ref.ci,
          data, img.naturalWidth, img.naturalHeight, ext,
        );
        return this.cursor.getPosition();
      }});
      this.textarea.focus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[promptAssignPictureImage] 그림 지정 실패:', err);
      showToast({
        message: `그림을 지정할 수 없습니다.\n${msg}`,
        durationMs: 6000,
      });
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  };
  input.click();
}

/**
 * [doogle] 개체 상자 맞히기 — 돌린 개체는 점을 개체 가운데 기준으로 거꾸로 돌려 회전 전 상자와 견준다. 쪽 배치 정보는
 * 회전 전 상자를 주므로, 예전에는 90° 돌린 도형의 보이는 부분 중 원래 상자 밖을 눌러도 골라지지 않았다.
 */
function pointInControlBox(this: any, ctrl: any, x: number, y: number): boolean {
  if (x >= ctrl.x && x <= ctrl.x + ctrl.w && y >= ctrl.y && y <= ctrl.y + ctrl.h) return true;
  if ((ctrl.type !== 'shape' && ctrl.type !== 'image') || ctrl.cellPath || ctrl.headerFooter || ctrl.noteRef) return false;
  const cx = ctrl.x + ctrl.w / 2, cy = ctrl.y + ctrl.h / 2;
  if (Math.hypot(x - cx, y - cy) > Math.hypot(ctrl.w, ctrl.h) / 2) return false; // 어느 각도로 돌려도 닿지 않는다
  let deg = 0;
  try {
    const props = ctrl.type === 'image'
      ? this.wasm.getPictureProperties(ctrl.secIdx, ctrl.paraIdx, ctrl.controlIdx)
      : this.wasm.getShapeProperties(ctrl.secIdx, ctrl.paraIdx, ctrl.controlIdx);
    deg = Number(props?.rotationAngle ?? 0) || 0;
  } catch { return false; }
  if (deg % 360 === 0) return false;
  const rad = -deg * Math.PI / 180;
  const dx = x - cx, dy = y - cy;
  const rx = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
  const ry = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
  return rx >= ctrl.x && rx <= ctrl.x + ctrl.w && ry >= ctrl.y && ry <= ctrl.y + ctrl.h;
}

export function findPictureAtClick(this: any,
  pageIdx: number, pageX: number, pageY: number,
): PictureObjectRef | null {
  try {
    const layout = { controls: this.wasm.getPageControlLayout(pageIdx).controls.filter((c: any) => isSupportedControlInMode(c, !!this.cursor?.isInHeaderFooter?.())) };
    // 연결선의 경로는 넓은 도형·그림 경계 상자 안에 놓이는 경우가 많다. 경계 상자보다
    // 먼저 실제 선 경로를 판정해야 #7333 8쪽처럼 화살표 클릭이 컨테이너 선택으로 바뀌지 않는다.
    const topLine = layout.controls
      .filter((ctrl: any) => ctrl.type === 'line' && ctrl.secIdx !== undefined &&
        ctrl.paraIdx !== undefined && ctrl.controlIdx !== undefined &&
        ctrl.wrap !== 'behindText' && !isMasterPageDecoration(ctrl) &&
        isLineControlHit(ctrl, pageX, pageY))
      .reduce((top: any, line: any) => top === null || isAboveControl(line, top) ? line : top, null);
    if (topLine) return controlToRef(topLine, pageIdx);

    // [Task #1171, #7333] 글상자 컨테이너와 그 안의 cellPath picture가 겹치면 picture를
    // 우선 선택한다. 다만 같은 문단의 **독립 전경 Shape**까지 컨테이너로 취급하면, #7333
    // 8쪽에서 작은 주석 도형을 눌러도 뒤의 스크린샷 picture가 선택된다. cellPath의 조상인
    // Shape에만 기존 picture 우선을 적용하고, 독립 Shape는 먼저 선택한다.
    // BehindText 그림은 기존 2차 패스 정책 유지로 제외.
    {
      const hitShapes: any[] = [];
      const nestedPictures: any[] = [];
      for (const ctrl of layout.controls) {
        if (ctrl.secIdx === undefined || ctrl.wrap === 'behindText' || isMasterPageDecoration(ctrl)) continue;
        const inBox = pointInControlBox.call(this, ctrl, pageX, pageY);
        if (!inBox) continue;
        if (ctrl.type === 'shape') hitShapes.push(ctrl);
        else if ((ctrl.type === 'image' || ctrl.type === 'equation') && ctrl.cellPath) nestedPictures.push(ctrl);
      }
      const foregroundShape = hitShapes
        .filter((shape) => !nestedPictures.some((picture) =>
          isNestedCellDescendantOfControl(shape, picture)))
        .reduce((top: any, shape: any) => top === null || isAboveControl(shape, top) ? shape : top, null);
      if (foregroundShape) return controlToRef(foregroundShape, pageIdx);

      const nestedPic = nestedPictures.reduce(
        (top: any, picture: any) => top === null || isAboveControl(picture, top) ? picture : top,
        null,
      );
      if (hitShapes.length > 0 && nestedPic) {
        return { sec: nestedPic.secIdx, ppi: nestedPic.paraIdx, ci: nestedPic.controlIdx, type: nestedPic.type, cellIdx: nestedPic.cellIdx, cellParaIdx: nestedPic.cellParaIdx, outerTableControlIdx: nestedPic.outerTableControlIdx, cellPath: nestedPic.cellPath, noteRef: nestedPic.noteRef, headerFooter: nestedPic.headerFooter, missing: nestedPic.missing, pageIndex: pageIdx };
      }
    }
    // Task #516 결함 3 (옵션 3-C): BehindText 그림은 텍스트 영역 위에서는 후순위.
    // 1차 패스: BehindText 가 아닌 그림 우선 hit-test.
    // 2차 패스: BehindText 그림은 텍스트 hit-test 결과가 비어 있을 때만 hit.
    // [Task #1280 v2] 겹침 클릭 = "최상단 개체" 선택. 첫-적중-반환 대신 적중 후보 전부를
    // 돌며 (plane, zOrder, stableIndex) 최댓값(렌더 정렬키, Stage1 노출)을 고른다.
    // 이로써 "보이는 것 = 클릭되는 것"(WYSIWYG) 정합. 단일 적중 시 결과 불변(회귀 0).
    const behindCtrls: any[] = [];
    let topHit: any = null;
    for (const ctrl of layout.controls) {
      if (ctrl.type !== 'image' && ctrl.type !== 'shape' && ctrl.type !== 'equation' && ctrl.type !== 'group' && ctrl.type !== 'line' && ctrl.type !== 'ole') continue;
      if (ctrl.secIdx === undefined || ctrl.paraIdx === undefined || ctrl.controlIdx === undefined) continue;
      if (isMasterPageDecoration(ctrl)) continue;
      // [Task #825] 머리말/꼬리말 그림: headerFooter marker 가 함께 있어야 lookup 가능.
      // (없으면 본문 picture 동작 그대로.)

      // BehindText 그림은 1차 패스 건너뛰고 2차 패스로 보류
      if (ctrl.wrap === 'behindText') {
        behindCtrls.push(ctrl);
        continue;
      }

      let hit = false;
      if (ctrl.type === 'line') {
        hit = isLineControlHit(ctrl, pageX, pageY);
      } else {
        // bbox 히트 판정
        hit = pointInControlBox.call(this, ctrl, pageX, pageY);
      }

      if (hit && (topHit === null || isAboveControl(ctrl, topHit))) {
        topHit = ctrl;
      }
    }
    if (topHit) {
      return controlToRef(topHit, pageIdx);
    }
    // 2차 패스: BehindText 그림 hit-test (옵션 3-C, Task #516).
    // 텍스트 hit-test 결과를 확인하여 텍스트가 있는 위치면 그림 hit 무시.
    // 텍스트가 없는 영역 (예: 빈 줄, 페이지 여백) 에서는 BehindText 그림 hit 허용.
    if (behindCtrls.length > 0) {
      let textHit = false;
      try {
        const ht = this.wasm.hitTest(pageIdx, pageX, pageY);
        // ht 가 유효하고 charOffset 이 텍스트 영역 안 (charOffset > 0 또는 paragraphIndex 가
        // 그림이 attach 된 빈 문단이 아님) 이면 텍스트 hit 으로 간주.
        // 보수적: ht 가 null/undefined 가 아니면 텍스트 영역으로 간주.
        if (ht && typeof ht.charOffset === 'number' && ht.charOffset > 0) {
          textHit = true;
        }
      } catch { /* hitTest 실패 시 그림 hit 허용 */ }

      if (!textHit) {
        for (const ctrl of behindCtrls) {
          if (pageX >= ctrl.x && pageX <= ctrl.x + ctrl.w &&
              pageY >= ctrl.y && pageY <= ctrl.y + ctrl.h) {
            return { sec: ctrl.secIdx, ppi: ctrl.paraIdx, ci: ctrl.controlIdx, type: ctrl.type, cellIdx: ctrl.cellIdx, cellParaIdx: ctrl.cellParaIdx, outerTableControlIdx: ctrl.outerTableControlIdx, cellPath: ctrl.cellPath, noteRef: ctrl.noteRef, headerFooter: ctrl.headerFooter, missing: ctrl.missing, pageIndex: pageIdx };
          }
        }
      }
    }
  } catch { /* ignore */ }
  return null;
}

/** 선택된 개체의 bbox를 페이지 레이아웃에서 찾는다. */
export function findPictureBbox(this: any,
  ref: { sec: number; ppi: number; ci: number; type?: 'image' | 'shape' | 'equation' | 'group' | 'line' | 'ole'; cellIdx?: number; cellParaIdx?: number; cellPath?: CellPathLike; noteRef?: any; pageIndex?: number },
): { pageIndex: number; x: number; y: number; w: number; h: number; x1?: number; y1?: number; x2?: number; y2?: number } | null {
  const matchType = ref.type ?? 'image';
  // line은 shape의 하위 타입 → layout에서 'line'으로 반환됨
  const layoutType = matchType === 'line' ? 'line' : matchType;
  try {
    const pageCount = this.wasm.pageCount;
    for (const p of exactSelectedControlLayoutPages(pageCount, ref.pageIndex)) {
      const layout = { controls: this.wasm.getPageControlLayout(p).controls.filter((c: any) => isSupportedControlInMode(c, !!this.cursor?.isInHeaderFooter?.())) };
      for (const ctrl of layout.controls) {
        if (matchesControlRef(ctrl, { ...ref, type: matchType } as PictureObjectRef, layoutType)) {
          // 표 셀 내 수식: cellIdx/cellParaIdx도 매칭
          if (matchType === 'equation' && ref.cellIdx !== undefined) {
            if (ctrl.cellIdx !== ref.cellIdx || ctrl.cellParaIdx !== ref.cellParaIdx) continue;
          }
          if (matchType === 'equation' && ref.noteRef) {
            const nr = ctrl.noteRef;
            if (!nr ||
                nr.kind !== ref.noteRef.kind ||
                nr.sectionIdx !== ref.noteRef.sectionIdx ||
                nr.paraIdx !== ref.noteRef.paraIdx ||
                nr.controlIdx !== ref.noteRef.controlIdx ||
                nr.noteParaIdx !== ref.noteRef.noteParaIdx ||
                nr.innerControlIdx !== ref.noteRef.innerControlIdx) continue;
          }
          return { pageIndex: p, x: ctrl.x, y: ctrl.y, w: ctrl.w, h: ctrl.h,
            x1: ctrl.x1, y1: ctrl.y1, x2: ctrl.x2, y2: ctrl.y2 };
        }
      }
    }
  } catch { /* ignore */ }
  return null;
}

/** 개체 선택 시 외곽선 + 핸들을 렌더링한다. */
function clearPictureSelectionRender(this: any): void {
  this.pictureObjectRenderer?.clear();
  clearObjectEditingPage(this.eventBus);
}

export function renderPictureObjectSelection(this: any): void {
  if (!this.pictureObjectRenderer) return;

  // 다중 선택: 합산 bbox로 핸들 표시
  if (this.cursor.isMultiPictureSelection()) {
    const refs = this.cursor.getSelectedPictureRefs();
    try {
      const zoom = this.viewportManager.getZoom();
      const boxes = [];
      for (const r of refs) {
        const bbox = this.findPictureBbox(r);
        if (bbox) boxes.push(bbox);
      }
      const summary = summarizeObjectSelection(boxes);
      if (summary) {
        const locked = refs.some((r: PictureObjectRef) => isObjectSizeProtected.call(this, r));
        this.pictureObjectRenderer.render(
          {
            pageIndex: summary.renderPageIndex,
            x: summary.x,
            y: summary.y,
            width: summary.width,
            height: summary.height,
          },
          zoom,
          0,
          locked,
        );
        this.eventBus.emit('editing-page-changed', summary.editingPageIndex);
      } else {
        clearPictureSelectionRender.call(this);
      }
    } catch {
      clearPictureSelectionRender.call(this);
    }
    return;
  }

  const ref = this.cursor.getSelectedPictureRef();
  if (!ref) {
    clearPictureSelectionRender.call(this);
    return;
  }
  const matchType = ref.type ?? 'image';
  const layoutType = matchType === 'line' ? 'line' : matchType;
  try {
    const zoom = this.viewportManager.getZoom();
    const pageCount = this.wasm.pageCount;
    for (const p of exactSelectedControlLayoutPages(pageCount, ref.pageIndex)) {
      const layout = { controls: this.wasm.getPageControlLayout(p).controls.filter((c: any) => isSupportedControlInMode(c, !!this.cursor?.isInHeaderFooter?.())) };
      for (const ctrl of layout.controls) {
        if (matchesControlRef(ctrl, ref as PictureObjectRef, layoutType)) {
          // 표 셀 내 수식: cellIdx/cellParaIdx도 매칭
          if (matchType === 'equation' && ref.cellIdx !== undefined) {
            if (ctrl.cellIdx !== ref.cellIdx || ctrl.cellParaIdx !== ref.cellParaIdx) continue;
          }
          if (matchType === 'equation' && ref.noteRef) {
            const nr = ctrl.noteRef;
            if (!nr ||
                nr.kind !== ref.noteRef.kind ||
                nr.sectionIdx !== ref.noteRef.sectionIdx ||
                nr.paraIdx !== ref.noteRef.paraIdx ||
                nr.controlIdx !== ref.noteRef.controlIdx ||
                nr.noteParaIdx !== ref.noteRef.noteParaIdx ||
                nr.innerControlIdx !== ref.noteRef.innerControlIdx) continue;
          }

          if (matchType === 'line') {
            // 직선/연결선: 시작점/끝점 핸들 (꺽인/곡선 연결선은 중간점 추가)
            let midPoint: { x: number; y: number } | undefined;
            try {
              const props = this.wasm.getShapeProperties(ref.sec, ref.ppi, ref.ci);
              // connectorType >= 3: 꺽인(3~5) 또는 곡선(6~8)
              if (props.connectorType !== undefined && props.connectorType >= 3) {
                if (props.connectorMidX !== undefined && props.connectorMidY !== undefined) {
                  // 실제 꺽임/곡선 제어점 좌표 (HWPUNIT → page px)
                  const PX = 96 / 7200;
                  midPoint = {
                    x: ctrl.x + props.connectorMidX * PX,
                    y: ctrl.y + props.connectorMidY * PX,
                  };
                } else {
                  midPoint = { x: (ctrl.x1 + ctrl.x2) / 2, y: (ctrl.y1 + ctrl.y2) / 2 };
                }
              }
            } catch { /* 일반 선 */ }
            this.pictureObjectRenderer.renderLine(
              { pageIndex: p, x1: ctrl.x1, y1: ctrl.y1, x2: ctrl.x2, y2: ctrl.y2,
                x: ctrl.x, y: ctrl.y, width: ctrl.w, height: ctrl.h },
              zoom,
              midPoint,
            );
            this.eventBus.emit('editing-page-changed', p);
            return;
          }

          const bx = ctrl.x, by = ctrl.y, bw = ctrl.w, bh = ctrl.h;

          // 회전각 조회 (shape + image)
          let rotAngle = 0;
          let locked = false;
          if (ref.type !== 'equation') {
            try {
              const props = getObjectProperties.call(this, ref);
              rotAngle = (props.rotationAngle as number) ?? 0;
              locked = !!props.sizeProtect;
            } catch { /* ignore */ }
          }

          this.pictureObjectRenderer.render(
            { pageIndex: p, x: bx, y: by, width: bw, height: bh },
            zoom,
            rotAngle,
            locked,
          );
          this.eventBus.emit('editing-page-changed', p);
          syncOleObjectCaret.call(this, ref as PictureObjectRef, zoom);
          return;
        }
      }
    }
    clearPictureSelectionRender.call(this);
  } catch (e) {
    console.warn('[InputHandler] renderPictureObjectSelection 실패:', e);
    clearPictureSelectionRender.call(this);
  }
}

export function exitPictureObjectSelectionIfNeeded(this: any): void {
  if (this.cursor.isInPictureObjectSelection()) {
    this.cursor.exitPictureObjectSelection();
    this.pictureObjectRenderer?.clear();
    this.eventBus.emit('picture-object-selection-changed', false);
  }
}

/** 클릭 좌표가 글상자의 경계선 위인지 판정한다. */
export function isShapeBorderClick(this: any,
  pageX: number, pageY: number,
  shape: { sec: number; ppi: number; ci: number },
): boolean {
  const THRESHOLD = 3; // px
  const bbox = findPictureBbox.call(this, { ...shape, type: 'shape' as const });
  if (!bbox) return false;
  const dx = Math.min(pageX - bbox.x, bbox.x + bbox.w - pageX);
  const dy = Math.min(pageY - bbox.y, bbox.y + bbox.h - pageY);
  return dx <= THRESHOLD || dy <= THRESHOLD;
}

// ─── 개체 속성 조회 헬퍼 (그림/글상자 분기) ──────────────

/** 개체 속성을 타입에 따라 조회한다. */
export function getObjectProperties(this: any, ref: PictureObjectRef): any {
  if (ref.type === 'shape' || ref.type === 'line' || ref.type === 'group' || ref.type === 'ole') {
    if (ref.headerFooter) {
      return this.wasm.getHeaderFooterShapeProperties(ref.sec, ref.headerFooter.outerParaIdx, ref.headerFooter.outerControlIdx, ref.ppi, ref.ci);
    }
    if (hasCellPath(ref)) {
      return this.wasm.getCellShapePropertiesByPath(ref.sec, ref.ppi, ref.cellPath, ref.ci);
    }
    return this.wasm.getShapeProperties(ref.sec, ref.ppi, ref.ci);
  }
  if (ref.type === 'image' && ref.headerFooter) {
    return this.wasm.getHeaderFooterPictureProperties(
      ref.sec,
      ref.headerFooter.outerParaIdx,
      ref.headerFooter.outerControlIdx,
      ref.ppi,
      ref.ci,
    );
  }
  if (ref.type === 'image' && hasCellPath(ref)) {
    return this.wasm.getCellPicturePropertiesByPath(ref.sec, ref.ppi, ref.cellPath, ref.ci);
  }
  return this.wasm.getPictureProperties(ref.sec, ref.ppi, ref.ci);
}

/** 개체 속성을 타입에 따라 변경한다. */
export function setObjectProperties(this: any, ref: PictureObjectRef, props: Record<string, unknown>): void {
  if (ref.type === 'shape' || ref.type === 'line' || ref.type === 'group' || ref.type === 'ole') {
    if (ref.headerFooter) {
      this.wasm.setHeaderFooterShapeProperties(ref.sec, ref.headerFooter.outerParaIdx, ref.headerFooter.outerControlIdx, ref.ppi, ref.ci, props);
      return;
    }
    if (hasCellPath(ref)) {
      this.wasm.setCellShapePropertiesByPath(ref.sec, ref.ppi, ref.cellPath, ref.ci, props);
      return;
    }
    this.wasm.setShapeProperties(ref.sec, ref.ppi, ref.ci, props);
  } else {
    if (ref.type === 'image' && ref.headerFooter) {
      this.wasm.setHeaderFooterPictureProperties(
        ref.sec,
        ref.headerFooter.outerParaIdx,
        ref.headerFooter.outerControlIdx,
        ref.ppi,
        ref.ci,
        props,
      );
      return;
    }
    if (ref.type === 'image' && hasCellPath(ref)) {
      this.wasm.setCellPicturePropertiesByPath(ref.sec, ref.ppi, ref.cellPath, ref.ci, props);
      return;
    }
    this.wasm.setPictureProperties(ref.sec, ref.ppi, ref.ci, props);
  }
}

/** 크기 고정 개체인지 조회한다. 조회 실패 시 기존 조작 흐름을 막지 않는다. */
export function isObjectSizeProtected(this: any, ref: PictureObjectRef | null | undefined): boolean {
  if (!ref) return false;
  try {
    const props = getObjectProperties.call(this, ref);
    return !!props?.sizeProtect;
  } catch {
    return false;
  }
}

/** 개체를 타입에 따라 삭제한다. */
export function deleteObjectControl(this: any, ref: PictureObjectRef): void {
  if (ref.type === 'shape' || ref.type === 'group' || ref.type === 'line' || ref.type === 'ole') {
    if (ref.headerFooter) {
      this.wasm.deleteHeaderFooterShapeControl(ref.sec, ref.headerFooter.outerParaIdx, ref.headerFooter.outerControlIdx, ref.ppi, ref.ci);
    } else if (hasCellPath(ref)) {
      this.wasm.deleteCellShapeControlByPath(ref.sec, ref.ppi, ref.cellPath, ref.ci);
    } else {
      this.wasm.deleteShapeControl(ref.sec, ref.ppi, ref.ci);
    }
  } else if (ref.type === 'equation') {
    this.wasm.deleteEquationControl(ref.sec, ref.ppi, ref.ci);
  } else {
    if (hasCellPath(ref)) {
      this.wasm.deleteCellPictureControlByPath(ref.sec, ref.ppi, ref.cellPath, ref.ci);
      return;
    }
    this.wasm.deletePictureControl(ref.sec, ref.ppi, ref.ci);
  }
}

// ─── Shift+방향키 크기 조절 (#1231) ─────────────────────

/**
 * 그림 객체 선택 모드에서 Shift+방향키로 개체 크기를 단계 조절한다 (한컴 정합).
 * 이동(moveSelectedPicture)과 동일한 격자 단계를 쓰고, 드래그 리사이즈와 동일하게
 * ResizeObjectCommand 로 Undo/Redo 를 기록한다. 셀/글상자/머리말 내 개체는
 * get/setObjectProperties 의 경로 분기를 그대로 탄다.
 */
export function resizeSelectedPicture(this: any, key: ArrowKey): void {
  if (!this.cursor.getSelectedPictureRef()) return;
  // [doogle] 잇단 Shift+화살표(키 반복)는 한 프레임에 모아 한 번 적용한다(화살표 이동과 같은 규칙,
  // input-handler-table.ts moveSelectedPicture). 크기를 바꿀 때마다 엔진이 구역 전체를 다시 조판해
  // 64쪽 문서에서 한 번에 0.5초 넘게 걸렸고, 키를 누르고 있으면 그만큼 쌓여 멈췄다.
  const batch = (this._pictureResizeKeys ??= { keys: [] as ArrowKey[], raf: 0 });
  batch.keys.push(key);
  if (batch.raf) return;
  batch.raf = requestAnimationFrame(() => {
    const keys = batch.keys.splice(0);
    batch.raf = 0;
    if (keys.length) applyArrowResize.call(this, keys);
  });
}

function applyArrowResize(this: any, keys: ArrowKey[]): void {
  const refs = this.cursor.getSelectedPictureRefs();
  const ref = this.cursor.getSelectedPictureRef();
  if (!ref) return;

  const step = Math.round(this.gridStepMm * 7200 / 25.4); // mm → HWPUNIT
  const targets = refs.length > 1 ? refs : [ref];
  try {
    // 1단계: 조회/계산만 먼저 전부 수행 — 일부 개체 조회가 실패해도 문서는 무변경
    const pending: { r: PictureObjectRef; target: ObjectResizeTarget }[] = [];
    for (const r of targets) {
      const props = getObjectProperties.call(this, r);
      if (props.sizeProtect) continue;
      // 모은 키를 차례로 계산만 한다(문서는 아래에서 한 번 바꾼다)
      let w = props.width;
      let h = props.height;
      for (const k of keys) {
        const one = computeArrowResize(k, w, h, step);
        if (one) { w = one.after.width; h = one.after.height; }
      }
      const resized = w === props.width && h === props.height
        ? null
        : { before: { width: props.width, height: props.height }, after: { width: w, height: h } };
      if (!resized) continue;
      // [doogle] 가운데·오른쪽(아래) 정렬이면 크기만 바꿀 때 왼쪽 위 모서리가 밀린다 — 오프셋을 함께 맞춘다
      // (손잡이 크기 조절과 같은 규칙, offsetDeltaForAlign).
      const before = resized.before as Record<string, unknown>;
      const after = resized.after as Record<string, unknown>;
      const offH = offsetDeltaForAlign(props.horzAlign, 0, (after.width as number) - (before.width as number));
      const offV = offsetDeltaForAlign(props.vertAlign, 0, (after.height as number) - (before.height as number));
      if (!props.treatAsChar && offH !== 0) { before.horzOffset = props.horzOffset; after.horzOffset = props.horzOffset + offH; }
      if (!props.treatAsChar && offV !== 0) { before.vertOffset = props.vertOffset; after.vertOffset = props.vertOffset + offV; }
      pending.push({
        r,
        target: {
          sec: r.sec,
          ppi: r.ppi,
          ci: r.ci,
          type: r.type,
          cellPath: r.cellPath, headerFooter: r.headerFooter,
          before: resized.before,
          after: resized.after,
        },
      });
    }
    if (pending.length === 0) return;
    // 2단계: 적용 후 Undo 기록 (드래그 리사이즈와 동일 순서; 원본 ref 로 적용해
    // headerFooter 등 dispatch 필드를 보존한다)
    const journal = PictureResizeJournal.capture(this.wasm, pending.map(p => p.r));
    try {
      for (const { r, target } of pending) {
        setObjectProperties.call(this, r, target.after);
      }
      this.executeOperation({
        kind: 'record',
        command: journal.command(pending.map(p => p.target)),
      });
    } catch (error) {
      journal.cancel(this.wasm);
      throw error;
    }
    this.eventBus.emit('document-changed');
    this.renderPictureObjectSelection();
  } catch (err) {
    console.warn('[InputHandler] 개체 크기 조절 실패:', err);
  }
}

// ─── 핸들 드래그 리사이즈 ─────────────────────────

/** 1 page px = 7200/96 = 75 HWPUNIT */
const PX_TO_HWP = 7200 / 96;
// MIN_SIZE_HWP 는 picture-resize.ts 에서 import (드래그/키보드 리사이즈 공용 하한)

function isCornerResizeDir(dir: string): boolean {
  return dir === 'nw' || dir === 'ne' || dir === 'sw' || dir === 'se';
}

function isRotatedImageCornerResize(state: any, angleDeg: number): boolean {
  const normalized = ((angleDeg % 360) + 360) % 360;
  return state.ref?.type === 'image' && isCornerResizeDir(state.dir) && normalized !== 0;
}

function usesRotatedPictureFrame(state: any, angleDeg: number): boolean {
  const normalized = ((angleDeg % 360) + 360) % 360;
  return state.ref?.type === 'image' && normalized !== 0;
}

function frameFromActualPictureBbox(
  bbox: { x: number; y: number; width: number; height: number },
  angleDeg: number,
  rotatedFrame: boolean,
): { width: number; height: number; frameX: number; frameY: number } {
  const actualW = Math.max(bbox.width, 1);
  const actualH = Math.max(bbox.height, 1);
  let frameW = actualW;
  let frameH = actualH;

  if (rotatedFrame) {
    const rad = angleDeg * Math.PI / 180;
    const cosA = Math.abs(Math.cos(rad));
    const sinA = Math.abs(Math.sin(rad));
    frameW = actualW * cosA + actualH * sinA;
    frameH = actualW * sinA + actualH * cosA;
  }

  return {
    width: Math.max(Math.round(frameW * PX_TO_HWP), MIN_SIZE_HWP),
    height: Math.max(Math.round(frameH * PX_TO_HWP), MIN_SIZE_HWP),
    frameX: bbox.x - Math.max(0, frameW - actualW) / 2,
    frameY: bbox.y - Math.max(0, frameH - actualH) / 2,
  };
}

function originalFrameTopLeftFromState(
  state: any,
  rotatedFrame: boolean,
): { frameX: number; frameY: number } {
  if (!rotatedFrame) return { frameX: state.bbox.x, frameY: state.bbox.y };

  const frameW = Math.max((state.origWidth ?? 0) / PX_TO_HWP, state.bbox.w);
  const frameH = Math.max((state.origHeight ?? 0) / PX_TO_HWP, state.bbox.h);
  return {
    frameX: state.bbox.x - Math.max(0, frameW - state.bbox.w) / 2,
    frameY: state.bbox.y - Math.max(0, frameH - state.bbox.h) / 2,
  };
}

/**
 * 회전각을 반영하여 리사이즈 후 새 bbox(비회전 기준)를 계산한다.
 * - 마우스 delta를 도형 로컬 좌표계로 역변환한다.
 * - 반대편 꼭짓점(pivot)이 page 좌표에서 고정되도록 중심을 재계산한다.
 */
function calcResizedBboxRotated(
  state: any,
  e: MouseEvent,
  zoom: number,
): { x: number; y: number; width: number; height: number } {
  const angleDeg = (state.rotationAngle ?? 0) as number;
  const rad = angleDeg * Math.PI / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const dx = (e.clientX - state.startClientX) / zoom;
  const dy = (e.clientY - state.startClientY) / zoom;

  // 화면 좌표 delta → 도형 로컬 좌표계로 역변환
  const localDx = dx * cosA + dy * sinA;
  const localDy = -dx * sinA + dy * cosA;

  const w0 = state.bbox.w;
  const h0 = state.bbox.h;
  const cx0 = state.bbox.x + w0 / 2;
  const cy0 = state.bbox.y + h0 / 2;
  const dir: string = state.dir;

  // 크기 제한 없이 마우스 이동 반영 (반대편으로 넘어가면 음수 발생 가능)
  let valW = w0;
  let valH = h0;
  if (dir.includes('e')) valW = w0 + localDx;
  if (dir.includes('w')) valW = w0 - localDx;
  if (dir.includes('s')) valH = h0 + localDy;
  if (dir.includes('n')) valH = h0 - localDy;

  // 최종 출력용 크기는 절대값 사용 (최소 크기는 아주 작게만 제한)
  const MIN = 1; 
  if (isRotatedImageCornerResize(state, angleDeg)) {
    const signX = dir.includes('e') ? 1 : -1;
    const signY = dir.includes('s') ? 1 : -1;
    const diagonal = Math.hypot(w0, h0) || 1;
    const deltaAlongDiagonal = (signX * localDx * w0 + signY * localDy * h0) / diagonal;
    const minScale = MIN / Math.max(w0, h0, MIN);
    const scale = Math.max((diagonal + deltaAlongDiagonal) / diagonal, minScale);
    valW = w0 * scale;
    valH = h0 * scale;
  }
  const newW = Math.max(Math.abs(valW), MIN);
  const newH = Math.max(Math.abs(valH), MIN);

  // pivot: 드래그하지 않는 반대쪽 로컬 좌표 (원본 크기 기준)
  const pivotLocalX = dir.includes('e') ? -w0 / 2 : (dir.includes('w') ? w0 / 2 : 0);
  const pivotLocalY = dir.includes('s') ? -h0 / 2 : (dir.includes('n') ? h0 / 2 : 0);

  // pivot의 page 좌표 (고정)
  const pivotPageX = cx0 + pivotLocalX * cosA - pivotLocalY * sinA;
  const pivotPageY = cy0 + pivotLocalX * sinA + pivotLocalY * cosA;

  // 새 크기에서 pivot의 로컬 좌표 (valW/valH가 음수면 pivot 방향이 반전됨)
  const newPivotLocalX = dir.includes('e') ? -valW / 2 : (dir.includes('w') ? valW / 2 : 0);
  const newPivotLocalY = dir.includes('s') ? -valH / 2 : (dir.includes('n') ? valH / 2 : 0);

  // pivot 고정 조건으로 새 중심 계산
  const newCx = pivotPageX - (newPivotLocalX * cosA - newPivotLocalY * sinA);
  const newCy = pivotPageY - (newPivotLocalX * sinA + newPivotLocalY * cosA);

  return { x: newCx - newW / 2, y: newCy - newH / 2, width: newW, height: newH };
}

/** [doogle] 크기 조절 중인 개체의 가로·세로 정렬(끌기 시작 때 한 번 읽어 둔다). */
function resizeAlignOf(this: any, state: any): { h: unknown; v: unknown } {
  if (!state.align) {
    try {
      const p = getObjectProperties.call(this, state.ref);
      state.align = { h: p?.horzAlign, v: p?.vertAlign };
    } catch {
      state.align = { h: 'Left', v: 'Top' };
    }
  }
  return state.align;
}

export function updatePictureResizeDrag(this: any, e: MouseEvent): void {
  if (!this.pictureResizeState || !this.pictureObjectRenderer) return;
  const zoom = this.viewportManager.getZoom();
  const state = this.pictureResizeState;
  // Tiny TextBox handles overlap their text. A click without pointer movement
  // must not round the stored frame through the rendered selection bbox.
  if (!state.pointerMoved && e.clientX === state.startClientX && e.clientY === state.startClientY) return;
  state.pointerMoved = true;
  if (isObjectSizeProtected.call(this, state.ref)) {
    this.cleanupPictureResizeDrag();
    this.renderPictureObjectSelection();
    return;
  }

  try {
    state.resizeTransformJournal ??= PictureResizeJournal.capture(
      this.wasm, state.multiRefs ?? [state.ref],
    );
  } catch (error) {
    console.warn('[InputHandler] 그림 리사이즈 원본 보관 실패:', error);
    this.cleanupPictureResizeDrag();
    return;
  }

  // [doogle] 끄는 도중 Esc → 취소(원래 크기 그대로)
  bindDragEscape.call(this, state, () => this.pictureResizeState === state, () => {
    this.cleanupPictureResizeDrag();
    this.renderPictureObjectSelection();
  });

  // 핸들은 고정, 예비 테두리만 갱신
  const rotAngle = (state.rotationAngle ?? 0) as number;
  const newBbox = state.multiRefs
    ? this.calcResizedBbox(e, zoom)
    : calcResizedBboxRotated(state, e, zoom);

  // 모든 경우에 점선 프리뷰만 갱신하여 앵커는 제자리에 머물게 함
  this.pictureObjectRenderer.renderDragPreview(
    { pageIndex: state.pageIndex, ...newBbox },
    zoom,
    rotAngle,
  );

  // [doogle] 끄는 동안에는 점선 예비 테두리만 바꾸고 문서는 놓을 때(finishPictureResizeDrag) 한 번 바꾼다.
  // 종전에는 마우스가 움직일 때마다 크기·위치를 문서에 적용했고, 엔진이 그때마다 문서 전체를 다시 쪽
  // 나누어 여러 쪽 문서에서 한 번에 1초 넘게 걸렸다(끌기 멈춤). 한컴도 놓기 전에는 테두리만 보인다.
}

export function finishPictureResizeDrag(this: any, e: MouseEvent): void {
  const state = this.pictureResizeState;
  if (!state) { this.cleanupPictureResizeDrag(); return; }
  if (!state.pointerMoved && e.clientX === state.startClientX && e.clientY === state.startClientY) {
    this.cleanupPictureResizeDrag();
    this.renderPictureObjectSelection();
    return;
  }
  if (isObjectSizeProtected.call(this, state.ref) ||
      state.multiRefs?.some((r: PictureObjectRef) => isObjectSizeProtected.call(this, r))) {
    this.cleanupPictureResizeDrag();
    this.renderPictureObjectSelection();
    return;
  }

  const zoom = this.viewportManager.getZoom();
  const PX2HWP = PX_TO_HWP;

  try {
    state.resizeTransformJournal ??= PictureResizeJournal.capture(
      this.wasm, state.multiRefs ?? [state.ref],
    );
  } catch (error) {
    console.warn('[InputHandler] 그림 리사이즈 원본 보관 실패:', error);
    this.cleanupPictureResizeDrag();
    return;
  }

  // 다중 선택 리사이즈: 드래그 중 실시간 반영 완료 → 최종 확정만
  if (state.multiRefs && state.multiRefs.length > 0) {
    const newBbox = this.calcResizedBbox(e, zoom);
    const scaleX = newBbox.width / state.bbox.w;
    const scaleY = newBbox.height / state.bbox.h;
    const origX = state.bbox.x;
    const origY = state.bbox.y;
    const newOrigX = newBbox.x;
    const newOrigY = newBbox.y;
    const isCorner = ['nw', 'ne', 'sw', 'se'].includes(state.dir);

    try {
      const historyTargets = [];
      for (const r of state.multiRefs) {
        const relX = r.bboxX - origX;
        const relY = r.bboxY - origY;
        const sx = isCorner ? scaleX : (state.dir === 'n' || state.dir === 's' ? 1 : scaleX);
        const sy = isCorner ? scaleY : (state.dir === 'e' || state.dir === 'w' ? 1 : scaleY);
        const newPx = newOrigX + relX * sx;
        const newPy = newOrigY + relY * sy;
        const deltaH = Math.round((newPx - r.bboxX) * PX2HWP);
        const deltaV = Math.round((newPy - r.bboxY) * PX2HWP);
        const newW = Math.max(Math.round(r.origWidth * sx), MIN_SIZE_HWP);
        const newH = Math.max(Math.round(r.origHeight * sy), MIN_SIZE_HWP);
        const updated: Record<string, unknown> = { width: newW, height: newH };
        const before: Record<string, unknown> = { width: r.origWidth, height: r.origHeight };
        const align = resizeAlignOf.call(this, r);
        const offH = offsetDeltaForAlign(align.h, deltaH, newW - r.origWidth);
        const offV = offsetDeltaForAlign(align.v, deltaV, newH - r.origHeight);
        if (offH !== 0) {
          updated['horzOffset'] = r.origHorzOffset + offH;
          before['horzOffset'] = r.origHorzOffset;
        }
        if (offV !== 0) {
          updated['vertOffset'] = r.origVertOffset + offV;
          before['vertOffset'] = r.origVertOffset;
        }
        const changed = Object.keys(updated).some(key => updated[key] !== before[key]);
        if (!changed) continue;
        setObjectProperties.call(this, r, updated);
        historyTargets.push({ sec: r.sec, ppi: r.ppi, ci: r.ci, type: r.type, cellPath: r.cellPath, headerFooter: r.headerFooter, before, after: updated });
      }
      if (historyTargets.length > 0) {
        this.executeOperation({ kind: 'record', command: state.resizeTransformJournal.command(historyTargets) });
        state.resizeTransformJournal = null;
      }
      this.eventBus.emit('document-changed');
    } catch (err) {
      console.warn('[InputHandler] 다중 개체 리사이즈 실패:', err);
    }
    this.cleanupPictureResizeDrag();
    this.renderPictureObjectSelection();
    return;
  }

  // 단일 선택 리사이즈 (회전 반영: pivot 고정, 위치도 갱신)
  const newBbox = calcResizedBboxRotated(state, e, zoom);
  const rotAngle = (state.rotationAngle ?? 0) as number;
  const rotatedFrame = usesRotatedPictureFrame(state, rotAngle);
  const resizedFrame = frameFromActualPictureBbox(newBbox, rotAngle, rotatedFrame);
  const originalFrame = originalFrameTopLeftFromState(state, rotatedFrame);
  const newW = resizedFrame.width;
  const newH = resizedFrame.height;
  const newHorzOffset = Math.round(resizedFrame.frameX * PX2HWP);
  const newVertOffset = Math.round(resizedFrame.frameY * PX2HWP);
  const origHorzOffset = Math.round(originalFrame.frameX * PX2HWP);
  const origVertOffset = Math.round(originalFrame.frameY * PX2HWP);

  try {
    const updated: Record<string, unknown> = {};
    const before: Record<string, unknown> = {};
    if (newW !== state.origWidth) {
      updated['width'] = newW;
      before['width'] = state.origWidth;
    }
    if (newH !== state.origHeight) {
      updated['height'] = newH;
      before['height'] = state.origHeight;
    }
    const beforeHorzOffset = state.origHorzOffset ?? origHorzOffset;
    const beforeVertOffset = state.origVertOffset ?? origVertOffset;
    // offset 은 페이지 절대값이 아니라 "저장된 offset + 페이지좌표 델타"로 적용한다.
    // (글상자/셀 중첩 picture 는 offset 이 컨테이너 상대라, 페이지 절대값을 쓰면 밖으로 튕김.
    //  다중 선택 리사이즈 경로와 동일한 델타 방식 — 본문 그림은 before≈orig 이므로 동작 불변.)
    // [doogle] 정렬(가운데·오른쪽·아래)에 따라 오프셋 기준점이 다르다 — offsetDeltaForAlign.
    const align = resizeAlignOf.call(this, state);
    const deltaHorz = offsetDeltaForAlign(align.h, newHorzOffset - origHorzOffset, newW - state.origWidth);
    const deltaVert = offsetDeltaForAlign(align.v, newVertOffset - origVertOffset, newH - state.origHeight);
    if (deltaHorz !== 0) {
      updated['horzOffset'] = beforeHorzOffset + deltaHorz;
      before['horzOffset'] = beforeHorzOffset;
    }
    if (deltaVert !== 0) {
      updated['vertOffset'] = beforeVertOffset + deltaVert;
      before['vertOffset'] = beforeVertOffset;
    }
    if (Object.keys(updated).length > 0) {
      setObjectProperties.call(this, state.ref, updated);
      this.executeOperation({
        kind: 'record',
        command: state.resizeTransformJournal.command([{ sec: state.ref.sec, ppi: state.ref.ppi, ci: state.ref.ci, type: state.ref.type, cellPath: state.ref.cellPath, headerFooter: state.ref.headerFooter, before, after: updated }]),
      });
      state.resizeTransformJournal = null;
      this.eventBus.emit('document-changed');
    }
  } catch (err) {
    console.warn('[InputHandler] 개체 리사이즈 실패:', err);
  }
  this.cleanupPictureResizeDrag();
  this.renderPictureObjectSelection();
}

export function calcResizedBbox(this: any, e: MouseEvent, zoom: number): { x: number; y: number; width: number; height: number } {
  const s = this.pictureResizeState!;
  const dx = (e.clientX - s.startClientX) / zoom; // page px
  const dy = (e.clientY - s.startClientY) / zoom;
  const MIN = 1;

  let { x, y, w, h } = s.bbox;
  const dir = s.dir;

  // 가로 크기 및 위치 계산 (Flip 허용)
  if (dir.includes('e')) {
    const valW = s.bbox.w + dx;
    w = Math.max(Math.abs(valW), MIN);
    if (valW < 0) x = s.bbox.x + valW; // 반대편으로 넘어가면 시작점 이동
  } else if (dir.includes('w')) {
    const valW = s.bbox.w - dx;
    w = Math.max(Math.abs(valW), MIN);
    if (valW >= 0) x = s.bbox.x + dx;
    else x = s.bbox.x + s.bbox.w; // 반대편으로 넘어가면 오른쪽 끝이 시작점
  }

  // 세로 크기 및 위치 계산 (Flip 허용)
  if (dir.includes('s')) {
    const valH = s.bbox.h + dy;
    h = Math.max(Math.abs(valH), MIN);
    if (valH < 0) y = s.bbox.y + valH;
  } else if (dir.includes('n')) {
    const valH = s.bbox.h - dy;
    h = Math.max(Math.abs(valH), MIN);
    if (valH >= 0) y = s.bbox.y + dy;
    else y = s.bbox.y + s.bbox.h;
  }

  return { x, y, width: w, height: h };
}

export function cleanupPictureResizeDrag(this: any): void {
  if (this.pictureResizeState?.escHandler) document.removeEventListener('keydown', this.pictureResizeState.escHandler, true);
  const journal = this.pictureResizeState?.resizeTransformJournal;
  if (journal) {
    this.pictureResizeState.resizeTransformJournal = null;
    try { journal.cancel(this.wasm); }
    catch (error) { console.warn('[InputHandler] 그림 리사이즈 취소 복원 실패:', error); }
  }
  this.isPictureResizeDragging = false;
  this.pictureResizeState = null;
  this.container.style.cursor = '';
  if (this.dragRafId) {
    cancelAnimationFrame(this.dragRafId);
    this.dragRafId = 0;
  }
  this.pictureObjectRenderer?.clearDragPreview();
}

export function updatePictureMoveDrag(this: any, e: MouseEvent, fromAutoScroll = false): void {
  if (!this.pictureMoveState) return;
  const zoom = this.viewportManager.getZoom();
  const sc = this.container.querySelector('#scroll-content');
  if (!sc) return;
  const cr = sc.getBoundingClientRect();
  const cx = e.clientX - cr.left;
  const cy = e.clientY - cr.top;
  // 이동량은 끌기를 시작한 쪽의 좌표로 잰다. 마우스가 있는 쪽의 좌표로 재면 쪽 경계를
  // 넘는 순간 원점이 바뀌어 그림이 한 쪽 높이만큼 튄다. 놓은 쪽과 그 쪽 안 위치는 따로 둔다.
  const state = this.pictureMoveState;
  // [doogle] 끄는 도중 Esc → 끌기 취소(한컴). 끄는 동안 문서를 바꾸지 않으므로 예비 테두리만 지우면 된다.
  if (!state.escHandler) {
    state.escHandler = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || this.pictureMoveState !== state) return;
      ev.preventDefault();
      ev.stopPropagation();
      cancelPictureMoveDrag.call(this);
    };
    document.addEventListener('keydown', state.escHandler, true);
  }
  if (!fromAutoScroll) pictureMoveAutoScroll.call(this, state, e);
  const pi = this.virtualScroll.getPageAtPoint(cx, cy);
  const px = (cx - this.virtualScroll.getPageLeftResolved(state.pageIndex, sc.clientWidth)) / zoom;
  const py = (cy - this.virtualScroll.getPageOffset(state.pageIndex)) / zoom;
  state.dropPage = pi;
  state.dropX = (cx - this.virtualScroll.getPageLeftResolved(pi, sc.clientWidth)) / zoom;
  state.dropY = (cy - this.virtualScroll.getPageOffset(pi)) / zoom;

  // [doogle] 끄는 동안에는 문서를 바꾸지 않고 점선 예비 테두리만 옮긴다(한컴과 같다). 놓을 때 한 번만 적용한다.
  // 종전에는 마우스가 움직일 때마다 setPictureProperties 를 불렀는데, 엔진이 그때마다 문서 전체를 다시
  // 쪽 나누고(paginate) 캔버스 글자 폭 요청을 모아 69쪽 문서에서 한 번에 약 1.1초씩 걸렸다 — 끌기가 멈춘다.
  const totalH = Math.round((px - state.startPageX) * 75); // 1 page px = 75 HWPUNIT
  const totalV = Math.round((py - state.startPageY) * 75);
  if (totalH === state.totalDeltaH && totalV === state.totalDeltaV) return;
  state.totalDeltaH = totalH;
  state.totalDeltaV = totalV;
  state.lastPageX = px;
  state.lastPageY = py;
  try {
    state.previewBox ??= movePreviewBox.call(this, state);
    const box = state.previewBox;
    if (!box || !this.pictureObjectRenderer) return;
    this.pictureObjectRenderer.renderDragPreview(
      { pageIndex: box.pageIndex, x: box.x + totalH / 75, y: box.y + totalV / 75, width: box.w, height: box.h },
      zoom,
      box.rotation,
    );
  } catch (err) {
    console.warn('[InputHandler] 개체 이동 예비 테두리 실패:', err);
  }
}

/** [doogle] 끄는 중 화면 가장자리(보이는 문서 영역 위·아래 40px)에 오면 그쪽으로 스크롤한다 — 다른 쪽으로 옮기기. */
const PICTURE_DRAG_SCROLL_EDGE = 40;

function pictureDragScrollDelta(this: any, clientY: number): number {
  const c = this.container as HTMLElement;
  const r = c.getBoundingClientRect();
  const cs = getComputedStyle(c);
  // 유리 리본에서는 스크롤 영역이 리본·상태 표시줄 밑까지 깔려 있다 — 안쪽 여백을 뺀 보이는 띠로 잰다.
  const top = r.top + (parseFloat(cs.paddingTop) || 0);
  const bottom = r.bottom - (parseFloat(cs.paddingBottom) || 0);
  if (clientY < top + PICTURE_DRAG_SCROLL_EDGE) return -Math.min(40, Math.ceil((top + PICTURE_DRAG_SCROLL_EDGE - clientY) / 2) + 4);
  if (clientY > bottom - PICTURE_DRAG_SCROLL_EDGE) return Math.min(40, Math.ceil((clientY - bottom + PICTURE_DRAG_SCROLL_EDGE) / 2) + 4);
  return 0;
}

function pictureMoveAutoScroll(this: any, state: any, e: MouseEvent): void {
  state.lastEvent = e;
  if (pictureDragScrollDelta.call(this, e.clientY) === 0 || state.autoScrollRaf) return;
  const step = () => {
    state.autoScrollRaf = 0;
    if (this.pictureMoveState !== state) return;
    const ev = state.lastEvent as MouseEvent;
    const dy = pictureDragScrollDelta.call(this, ev.clientY);
    if (dy === 0) return;
    const c = this.container as HTMLElement;
    const before = c.scrollTop;
    c.scrollTop = before + dy;
    if (c.scrollTop === before) return;
    updatePictureMoveDrag.call(this, ev, true);
    state.autoScrollRaf = requestAnimationFrame(step);
  };
  state.autoScrollRaf = requestAnimationFrame(step);
}

/** [doogle] 끄는 도중 Esc 로 취소하는 처리기를 한 번만 단다(크기 조절·회전 끌기용). */
function bindDragEscape(this: any, state: any, isCurrent: () => boolean, cancel: () => void): void {
  if (state.escHandler) return;
  state.escHandler = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape' || !isCurrent()) return;
    ev.preventDefault();
    ev.stopPropagation();
    document.removeEventListener('keydown', state.escHandler, true);
    cancel();
  };
  document.addEventListener('keydown', state.escHandler, true);
}

function endPictureMoveDragListeners(state: any): void {
  if (state?.escHandler) document.removeEventListener('keydown', state.escHandler, true);
  if (state?.autoScrollRaf) cancelAnimationFrame(state.autoScrollRaf);
  if (state) state.autoScrollRaf = 0;
}

/** [doogle] 끌기 취소 — 문서는 그대로, 예비 테두리만 지운다. 뒤따르는 mouseup 은 상태가 없어 아무 일도 안 한다. */
function cancelPictureMoveDrag(this: any): void {
  endPictureMoveDragListeners(this.pictureMoveState);
  this.pictureObjectRenderer?.clearDragPreview();
  this.isPictureMoveDragging = false;
  this.pictureMoveState = null;
  this.container.style.cursor = '';
  if (this.dragRafId) {
    cancelAnimationFrame(this.dragRafId);
    this.dragRafId = 0;
  }
  this.renderPictureObjectSelection();
}

/** [doogle] 끌기 예비 테두리의 출발 상자 — 단일 선택은 그 개체, 여러 개면 합친 상자. */
function movePreviewBox(this: any, state: any): { pageIndex: number; x: number; y: number; w: number; h: number; rotation: number } | null {
  const refs = state.multiRefs || [state.ref];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, pageIndex = state.pageIndex;
  for (const r of refs) {
    const b = findPictureBbox.call(this, r);
    if (!b) continue;
    pageIndex = b.pageIndex;
    minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
  }
  if (minX === Infinity) return null;
  // 배치 상자(findPictureBbox)는 이미 화면에 놓인 축 정렬 상자다 — 회전 없이 그대로 옮겨 그린다.
  return { pageIndex, x: minX, y: minY, w: maxX - minX, h: maxY - minY, rotation: 0 };
}

export function finishPictureMoveDrag(this: any): void {
  if (this.pictureMoveState) {
    const { totalDeltaH, totalDeltaV, multiRefs } = this.pictureMoveState;
    endPictureMoveDragListeners(this.pictureMoveState);
    this.pictureObjectRenderer?.clearDragPreview();
    if ((totalDeltaH !== 0 || totalDeltaV !== 0) && relocatePictureToDropPage.call(this, this.pictureMoveState)) {
      // 놓은 쪽의 문단으로 옮겨 붙였다 (되돌리기 기록 포함).
    } else if (totalDeltaH !== 0 || totalDeltaV !== 0) {
      const targets = multiRefs || [{ ...this.pictureMoveState.ref, origHorzOffset: this.pictureMoveState.origHorzOffset, origVertOffset: this.pictureMoveState.origVertOffset }];
      // [doogle] 끄는 동안은 예비 테두리만 옮겼다 — 놓을 때 한 번 적용한다(정렬에 맞춘 오프셋 부호).
      const detached = new Map<any, ConnectorSubjects>();
      try {
        for (const r of targets) {
          const sub = detachConnectorForMove(this.wasm, r);
          if (sub) detached.set(r, sub);
          const p = getObjectProperties.call(this, r);
          setObjectProperties.call(this, r, {
            horzOffset: r.origHorzOffset + offsetDeltaForAlign(p.horzAlign, totalDeltaH),
            vertOffset: r.origVertOffset + offsetDeltaForAlign(p.vertAlign, totalDeltaV),
          });
        }
        try { this.wasm.updateConnectorsInSection(targets[0].sec); } catch { /* ignore */ }
      } catch (err) {
        console.warn('[InputHandler] 개체 이동 적용 실패:', err);
        // [doogle] 끌어 놓았는데 개체가 제자리로 돌아가면 사용자에겐 "이동이 안 된다"로만 보인다 — 이유를 알린다
        explainCommandFailure('개체 옮기기', err);
      }
      for (const r of targets) {
        const CmdClass = (r.type === 'shape' || r.type === 'line' || r.type === 'group' || r.type === 'ole') ? MoveShapeCommand : MovePictureCommand;
        // [doogle] 기록할 이동량은 화면 이동량이 아니라 실제 오프셋 변화다 — 정렬(오른쪽·아래)에 따라 부호가 다르다.
        let dH = totalDeltaH;
        let dV = totalDeltaV;
        try {
          const now = getObjectProperties.call(this, r);
          dH = now.horzOffset - r.origHorzOffset;
          dV = now.vertOffset - r.origVertOffset;
        } catch { /* 조회 실패 시 화면 이동량으로 기록 */ }
        this.executeOperation({
          kind: 'record',
          command: new CmdClass(
            r.sec, r.ppi, r.ci,
            dH, dV,
            r.origHorzOffset, r.origVertOffset,
            r.cellPath,
            undefined,
            detached.get(r),
            r.headerFooter,
          ),
          meta: { domain: 'object', refresh: 'none', dirtyScope: 'object' },
        });
      }
      this.eventBus.emit('document-changed');
      this.renderPictureObjectSelection();
    } else if (this.pictureMoveState.textEditHit) {
      // [doogle] 골라 둔 글상자 안쪽을 끌지 않고 눌렀다 놓음 → 그 자리로 글 편집 진입(한컴). input-handler-mouse 의
      // "글상자 객체 선택 중 내부 클릭" 분기와 같은 순서다.
      const hit = this.pictureMoveState.textEditHit;
      this.cursor.exitPictureObjectSelection();
      this.pictureObjectRenderer?.clear();
      this.eventBus.emit('picture-object-selection-changed', false);
      this.cursor.clearSelection();
      this.cursor.moveToHit(hit);
      this.cursor.resetPreferredX();
      this.active = true;
      this.updateCaret();
      this.textarea.focus();
    }
  }
  this.isPictureMoveDragging = false;
  this.pictureMoveState = null;
  this.container.style.cursor = '';
  if (this.dragRafId) {
    cancelAnimationFrame(this.dragRafId);
    this.dragRafId = 0;
  }
}

/**
 * 다른 쪽에 놓은 그림 하나를 그 쪽의 문단·셀 문단으로 옮겨 붙인다.
 *
 * 한컴은 개체를 다른 쪽으로 끌어 놓으면 조판 부호(앵커)를 놓은 자리의 문단으로 옮긴다.
 * 앵커가 원래 쪽에 남으면 그림이 원래 쪽 기준으로 그려져 쪽 밖으로 잘려 보이지 않는다.
 * 옮겨 붙인 뒤 놓은 자리와 실제 그려진 자리의 차이만큼 위치를 맞춘다.
 */
function relocatePictureToDropPage(this: any, state: any): boolean {
  const ref = state.ref as PictureObjectRef;
  const single = !state.multiRefs || state.multiRefs.length === 1;
  if (!single || state.dropPage === undefined || state.dropPage === state.pageIndex) return false;
  if (ref.type !== 'image' || ref.headerFooter || ref.noteRef) return false;
  const sc = this.container.querySelector('#scroll-content');
  if (!sc) return false;
  const find = (r: PictureObjectRef, page: number) => this.wasm.getPageControlLayout(page).controls
    .find((ctrl: any) => matchesControlRef(ctrl, r, 'image'));
  // 셀의 위치 제한이나 본문 회피로 미리보기 배치가 포인터를 따라오지 않을 수 있다.
  // 처음 잡은 점을 보존해 놓은 쪽의 좌표를 결정한다. 현재 그림의 배치로 추측하지 않는다.
  const target = {
    x: state.dropX - state.grabOffsetX,
    y: state.dropY - state.grabOffsetY,
  };
  const hit = this.wasm.hitTest(state.dropPage, state.dropX, state.dropY);
  if (!hit || hit.sectionIndex === undefined) return false;
  const inCell = Array.isArray(hit.cellPath) && hit.cellPath.length > 0;
  const pathJson = (path: any) => JSON.stringify((path ?? []).map((e: any) => ({
    controlIndex: e.controlIndex ?? e.controlIdx, cellIndex: e.cellIndex ?? e.cellIdx, cellParaIndex: e.cellParaIndex ?? e.cellParaIdx,
  })));
  // 끄는 동안 바꾼 위치를 되돌려 두어야 되돌리기(⌘Z)가 끌기 전 상태로 돌아간다.
  setObjectProperties.call(this, ref, { horzOffset: state.origHorzOffset, vertOffset: state.origVertOffset });
  let moved: PictureObjectRef | null = null;
  try {
    this.executeOperation({ kind: 'snapshot', operationType: 'relocatePicture', operation: (wasm: any) => {
      // 원래 컨테이너의 오프셋을 넘기지 않고 도착 컨테이너 원점의 배치부터 구한다.
      const r = wasm.relocateFloatingPicture(ref.sec, ref.ppi, pathJson(ref.cellPath), ref.ci,
        hit.sectionIndex, inCell ? hit.parentParaIndex : hit.paragraphIndex, hit.charOffset,
        inCell ? pathJson(hit.cellPath) : '[]', 0, 0);
      // 원본 그림을 빼면 hit-test 당시의 표 번호가 바뀔 수 있다.
      // Native가 반환한 실제 소유 경로를 위치 보정과 선택에서 함께 쓴다.
      moved = { sec: r.sec, ppi: r.paraIdx, ci: r.controlIdx, type: 'image', ...(r.cellPath.length ? { cellPath: r.cellPath } : {}) };
      const now = find(moved, state.dropPage);
      if (now) {
        const props = getObjectProperties.call(this, moved);
        setObjectProperties.call(this, moved, {
          horzOffset: props.horzOffset + offsetDeltaForAlign(props.horzAlign, (target.x - now.x) * 75),
          vertOffset: props.vertOffset + offsetDeltaForAlign(props.vertAlign, (target.y - now.y) * 75),
        });
      }
      return this.cursor.getPosition();
    }});
  } catch (err) {
    console.warn('[InputHandler] 다른 쪽으로 그림 옮겨 붙이기 실패:', err);
    // 종전 이동 기록이 이어받도록 끈 위치로 되돌려 놓는다.
    try {
      setObjectProperties.call(this, ref, {
        horzOffset: state.origHorzOffset + state.totalDeltaH,
        vertOffset: state.origVertOffset + state.totalDeltaV,
      });
    } catch { /* 문서가 바뀌었으면 그대로 둔다 */ }
    return false;
  }
  if (moved) {
    const m = moved as PictureObjectRef;
    this.cursor.exitPictureObjectSelection();
    this.cursor.enterPictureObjectSelectionDirect(m.sec, m.ppi, m.ci, 'image',
      undefined, undefined, undefined, undefined, m.cellPath, undefined);
    this.renderPictureObjectSelection();
    this.eventBus.emit('picture-object-selection-changed', true);
  }
  return true;
}

// ─── 회전 드래그 ─────────────────────────────────

/** 회전 드래그 중: 마우스 각도에 따라 실시간 회전 적용 */
export function updatePictureRotateDrag(this: any, e: MouseEvent): void {
  if (!this.pictureRotateState) return;
  if (isObjectSizeProtected.call(this, this.pictureRotateState.ref)) {
    this.isPictureRotateDragging = false;
    this.pictureRotateState = null;
    this.container.style.cursor = '';
    this.renderPictureObjectSelection();
    return;
  }
  const sc = this.container.querySelector('#scroll-content');
  if (!sc) return;
  const cr = sc.getBoundingClientRect();
  const mx = e.clientX - cr.left;
  const my = e.clientY - cr.top;

  const s = this.pictureRotateState;
  const currentAngle = Math.atan2(my - s.centerY, mx - s.centerX);
  let deltaDeg = (currentAngle - s.startAngle) * (180 / Math.PI);

  // Ctrl 키: 15° 단위 스냅
  let newAngle = s.origAngle + deltaDeg;
  if (e.ctrlKey) {
    newAngle = Math.round(newAngle / 15) * 15;
  }
  // -360 ~ 360 범위로 정규화
  newAngle = ((newAngle % 360) + 360) % 360;
  if (newAngle > 180) newAngle -= 360;

  // [doogle] 끄는 동안에는 돌린 점선 예비 테두리만 그리고, 문서는 놓을 때 한 번 바꾼다(이동·크기 조절과 같은
  // 이유 — 프레임마다 문서에 적용하면 엔진이 문서 전체를 다시 쪽 나눠 여러 쪽 문서에서 끌기가 멈춘다).
  s.pendingAngle = Math.round(newAngle);
  // [doogle] 끄는 도중 Esc → 취소(원래 각도 그대로)
  bindDragEscape.call(this, s, () => this.pictureRotateState === s, () => {
    this.pictureObjectRenderer?.clearDragPreview();
    this.isPictureRotateDragging = false;
    this.pictureRotateState = null;
    this.container.style.cursor = '';
    this.renderPictureObjectSelection();
  });
  try {
    s.previewBox ??= findPictureBbox.call(this, s.ref);
    const b = s.previewBox;
    if (b && this.pictureObjectRenderer) {
      // 배치 상자는 지금 각도로 돌린 외접 상자다 — 그 가운데에 회전 전 크기의 테두리를 새 각도로 그린다.
      const p = getObjectProperties.call(this, s.ref);
      const w = (p.width ?? 0) / PX_TO_HWP || b.w;
      const h = (p.height ?? 0) / PX_TO_HWP || b.h;
      this.pictureObjectRenderer.renderDragPreview(
        { pageIndex: b.pageIndex, x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, width: w, height: h },
        this.viewportManager.getZoom(),
        s.pendingAngle,
      );
    }
  } catch (err) {
    console.warn('[InputHandler] 개체 회전 예비 테두리 실패:', err);
  }
}

/** 회전 드래그 종료: 최종 회전각을 Undo 히스토리에 기록하고 핸들을 최종 위치로 스냅 */
export function finishPictureRotateDrag(this: any, _e: MouseEvent): void {
  // [Task #2759] 드래그 중 setObjectProperties({rotationAngle})가 문서에 이미 반영됐으나
  // 미기록이면 undo 불가·redo 미무효화·스냅샷 undo 동반 파괴. finishPictureResizeDrag 와
  // 동형으로 kind:'record' 로 사후 기록한다(origAngle 은 드래그 시작 시 캡처됨).
  const state = this.pictureRotateState;
  this.pictureObjectRenderer?.clearDragPreview();
  if (state?.escHandler) document.removeEventListener('keydown', state.escHandler, true);
  if (state) {
    try {
      // [doogle] 끄는 동안은 예비 테두리만 돌렸다 — 놓을 때 한 번 적용한다.
      if (state.pendingAngle !== undefined && state.pendingAngle !== Math.round(state.origAngle)) {
        setObjectProperties.call(this, state.ref, { rotationAngle: state.pendingAngle });
        this.eventBus.emit('document-changed');
      }
      const props = getObjectProperties.call(this, state.ref);
      const finalAngle = Math.round((props?.rotationAngle as number) ?? state.origAngle);
      const record = computeRotationRecord(state.origAngle, finalAngle);
      if (record) {
        this.executeOperation({
          kind: 'record',
          command: new ResizeObjectCommand([{
            sec: state.ref.sec, ppi: state.ref.ppi, ci: state.ref.ci,
            type: state.ref.type, cellPath: state.ref.cellPath,
            before: record.before, after: record.after,
          }]),
        });
      }
    } catch (err) {
      console.warn('[InputHandler] 개체 회전 기록 실패:', err);
    }
  }
  this.isPictureRotateDragging = false;
  this.pictureRotateState = null;
  this.container.style.cursor = '';
  if (this.dragRafId) {
    cancelAnimationFrame(this.dragRafId);
    this.dragRafId = 0;
  }
  this.renderPictureObjectSelection();
}
