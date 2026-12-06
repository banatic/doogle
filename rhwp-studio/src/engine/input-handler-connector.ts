import { isBodyControl } from './picture-hit-policy.ts';
/** 연결선 드로잉 모드 — input-handler에서 호출되는 헬퍼 함수 */
/* eslint-disable @typescript-eslint/no-explicit-any */

/** 개체의 4방향 연결점 (상/우/하/좌 중점) */
export interface ConnectionPoint {
  /** 페이지 내 절대 X (page px) */
  x: number;
  /** 페이지 내 절대 Y (page px) */
  y: number;
  /** 연결점 인덱스 (0=상, 1=우, 2=하, 3=좌) */
  index: number;
  /** 소속 개체 참조 */
  sec: number;
  ppi: number;
  ci: number;
  /** 개체 instance_id (SubjectID용) */
  instanceId: number;
}

/** 페이지 위의 모든 도형에서 마우스에 가장 가까운 연결점을 찾는다. */
export function findNearestConnectionPoint(
  this: any,
  pageIdx: number,
  pageX: number,
  pageY: number,
  threshold: number = 10,
  excludeRef?: { sec: number; ppi: number; ci: number },
): ConnectionPoint | null {
  try {
    const layout = { controls: this.wasm.getPageControlLayout(pageIdx).controls.filter(isBodyControl) };
    let best: ConnectionPoint | null = null;
    let bestDist = threshold;

    for (const ctrl of layout.controls) {
      // 연결 가능 개체: shape, image, group (표/수식/선 제외)
      if (ctrl.type !== 'shape' && ctrl.type !== 'image' && ctrl.type !== 'group') continue;
      if (ctrl.secIdx === undefined || ctrl.paraIdx === undefined || ctrl.controlIdx === undefined) continue;
      // 시작 개체 자신은 제외
      if (excludeRef && ctrl.secIdx === excludeRef.sec && ctrl.paraIdx === excludeRef.ppi && ctrl.controlIdx === excludeRef.ci) continue;

      const cx = ctrl.x + ctrl.w / 2;
      const cy = ctrl.y + ctrl.h / 2;
      // 4방향 연결점
      const points = [
        { x: cx, y: ctrl.y, index: 0 },           // 상
        { x: ctrl.x + ctrl.w, y: cy, index: 1 },  // 우
        { x: cx, y: ctrl.y + ctrl.h, index: 2 },  // 하
        { x: ctrl.x, y: cy, index: 3 },            // 좌
      ];

      for (const pt of points) {
        const dist = Math.hypot(pageX - pt.x, pageY - pt.y);
        if (dist < bestDist) {
          bestDist = dist;
          // instanceId는 getShapeProperties에서 조회 (나중에 연결 시)
          best = {
            x: pt.x, y: pt.y, index: pt.index,
            sec: ctrl.secIdx, ppi: ctrl.paraIdx, ci: ctrl.controlIdx,
            instanceId: 0, // 나중에 채움
          };
        }
      }
    }
    return best;
  } catch {
    return null;
  }
}

/** 연결점 오버레이: 호버된 개체의 4방향 연결점을 표시 */
export function showConnectionPointOverlay(
  this: any,
  pageIdx: number,
  pageX: number,
  pageY: number,
): void {
  removeConnectionPointOverlay.call(this);

  const layout = { controls: this.wasm.getPageControlLayout(pageIdx).controls.filter(isBodyControl) };
  const sc = this.container.querySelector('#scroll-content');
  if (!sc) return;
  const zoom = this.viewportManager.getZoom();
  const po = this.virtualScroll.getPageOffset(pageIdx);
  const pw = this.virtualScroll.getPageWidth(pageIdx);
  const pl = this.virtualScroll.getPageLeftResolved(pageIdx, sc.clientWidth);

  // 마우스 근처 개체 찾기 (bbox 내부)
  for (const ctrl of layout.controls) {
    if (ctrl.type !== 'shape' && ctrl.type !== 'image' && ctrl.type !== 'group') continue;
    if (pageX < ctrl.x || pageX > ctrl.x + ctrl.w || pageY < ctrl.y || pageY > ctrl.y + ctrl.h) continue;

    const cx = ctrl.x + ctrl.w / 2;
    const cy = ctrl.y + ctrl.h / 2;
    const points = [
      { x: cx, y: ctrl.y },
      { x: ctrl.x + ctrl.w, y: cy },
      { x: cx, y: ctrl.y + ctrl.h },
      { x: ctrl.x, y: cy },
    ];

    const overlay = document.createElement('div');
    overlay.className = 'connector-points-overlay';
    overlay.style.position = 'absolute';
    overlay.style.pointerEvents = 'none';
    overlay.style.zIndex = '1000';

    for (const pt of points) {
      const screenX = pl + pt.x * zoom;
      const screenY = po + pt.y * zoom;
      const dot = document.createElement('div');
      dot.style.cssText = `
        position: absolute; left: ${screenX - 4}px; top: ${screenY - 4}px;
        width: 8px; height: 8px; background: white; border: 1.5px solid #4a90d9;
        pointer-events: none;
      `;
      // 가까운 점은 연두색
      const dist = Math.hypot(pageX - pt.x, pageY - pt.y);
      if (dist < 10) {
        dot.style.background = '#7fdb7f';
        dot.style.borderColor = '#2d8a2d';
      }
      overlay.appendChild(dot);
    }

    sc.appendChild(overlay);
    this.connectorOverlay = overlay;
    break; // 첫 번째 매칭 개체만
  }
}

/** 연결점 오버레이 제거 */
export function removeConnectionPointOverlay(this: any): void {
  if (this.connectorOverlay) {
    this.connectorOverlay.remove();
    this.connectorOverlay = null;
  }
}

/** 연결선 드로잉 미리보기 (시작점에서 현재 마우스까지 선) */
export function updateConnectorPreview(
  this: any,
  startX: number, startY: number,
  endX: number, endY: number,
  pageIdx: number,
): void {
  removeConnectorPreview.call(this);
  const sc = this.container.querySelector('#scroll-content');
  if (!sc) return;
  const zoom = this.viewportManager.getZoom();
  const po = this.virtualScroll.getPageOffset(pageIdx);
  const pw = this.virtualScroll.getPageWidth(pageIdx);
  const pl = this.virtualScroll.getPageLeftResolved(pageIdx, sc.clientWidth);

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'connector-preview');
  svg.style.cssText = `position: absolute; left: 0; top: 0; width: 100%; height: 100%; pointer-events: none; z-index: 999;`;

  const x1 = pl + startX * zoom;
  const y1 = po + startY * zoom;
  const x2 = pl + endX * zoom;
  const y2 = po + endY * zoom;

  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line.setAttribute('x1', String(x1));
  line.setAttribute('y1', String(y1));
  line.setAttribute('x2', String(x2));
  line.setAttribute('y2', String(y2));
  line.setAttribute('stroke', '#4a90d9');
  line.setAttribute('stroke-width', '1.5');
  line.setAttribute('stroke-dasharray', '4,4');
  svg.appendChild(line);

  sc.appendChild(svg);
  (this as any)._connectorPreviewSvg = svg;
}

export function removeConnectorPreview(this: any): void {
  if ((this as any)._connectorPreviewSvg) {
    (this as any)._connectorPreviewSvg.remove();
    (this as any)._connectorPreviewSvg = null;
  }
}

/** 연결선 드로잉 완료: 시작/끝 연결점으로 연결선 생성 */
export function finishConnectorDrawing(
  this: any,
  startPt: ConnectionPoint,
  endPt: ConnectionPoint,
  connectorType: string,
  pageIdx?: number,
): void {
  removeConnectorPreview.call(this);
  removeConnectionPointOverlay.call(this);

  // SHAPE_COMPONENT inst_id 조회 (= SubjectID, 변환 불필요)
  if (startPt.ppi >= 0) try {
    const startProps = this.wasm.getShapeProperties(startPt.sec, startPt.ppi, startPt.ci);
    startPt.instanceId = startProps.scInstId ?? startProps.instanceId ?? 0;
  } catch { /* ignore */ }
  if (endPt.ppi >= 0) try {
    const endProps = this.wasm.getShapeProperties(endPt.sec, endPt.ppi, endPt.ci);
    endPt.instanceId = endProps.scInstId ?? endProps.instanceId ?? 0;
  } catch { /* ignore */ }

  // 연결선의 위치/크기 계산 (HWPUNIT)
  const PX2HWP = 7200 / 96;
  const minX = Math.min(startPt.x, endPt.x);
  const minY = Math.min(startPt.y, endPt.y);
  const maxX = Math.max(startPt.x, endPt.x);
  const maxY = Math.max(startPt.y, endPt.y);
  const wHwp = Math.max(Math.round((maxX - minX) * PX2HWP), 1);
  const hHwp = Math.max(Math.round((maxY - minY) * PX2HWP), 1);
  const horzOffset = Math.round(minX * PX2HWP);
  const vertOffset = Math.round(minY * PX2HWP);
  const lineFlipX = startPt.x > endPt.x;
  const lineFlipY = startPt.y > endPt.y;

  // [doogle] 붙일 문단 — 이어진 시작 개체의 문단, 자유 시작점이면 그 쪽 그 자리 아래 문단. 예전에는 캐럿 문단이라
  // 캐럿과 다른 쪽에 그린 연결선이 캐럿 쪽에 생겼다. 둘 다 못 찾으면 캐럿 문단.
  const pos = this.cursor.getPosition();
  let anchor: { sec: number; para: number; off: number } | null = null;
  if (startPt.ppi >= 0 && startPt.sec >= 0) {
    // 그 문단 끝에 붙인다 — 맨 앞에 넣으면 같은 문단 개체들의 번호가 밀린다
    let end = 0;
    try { end = this.wasm.getParagraphLength(startPt.sec, startPt.ppi); } catch { /* 0 */ }
    anchor = { sec: startPt.sec, para: startPt.ppi, off: end };
  } else if (typeof pageIdx === 'number') {
    try {
      const ht = this.wasm.hitTest(pageIdx, startPt.x, startPt.y);
      if (ht && ht.sectionIndex !== undefined) {
        anchor = ht.parentParaIndex !== undefined
          ? { sec: ht.sectionIndex, para: ht.parentParaIndex, off: 0 }
          : { sec: ht.sectionIndex, para: ht.paragraphIndex, off: ht.charOffset ?? 0 };
      }
    } catch { /* 캐럿 문단 */ }
  }
  const sec = anchor?.sec ?? pos.sectionIndex;
  const paraIdx = anchor?.para ?? pos.paragraphIndex;
  const charOffset = anchor?.off ?? pos.charOffset;

  try {
    // [doogle] 되돌리기 기록에 남긴다(InputHandler.createShapeRecorded)
    const result = this.createShapeRecorded({
      anchorResolved: anchor !== null,
      sectionIdx: sec,
      paraIdx,
      charOffset,
      width: wHwp,
      height: hHwp,
      horzOffset,
      vertOffset,
      shapeType: connectorType,
      treatAsChar: false, textWrap: 'InFrontOfText',
      lineFlipX,
      lineFlipY,
      // 연결선 전용 필드
      startSubjectID: startPt.instanceId,
      startSubjectIndex: startPt.index,
      endSubjectID: endPt.instanceId,
      endSubjectIndex: endPt.index,
    });
    if (result.ok) {
      this.eventBus.emit('document-changed');
      this.cursor.enterPictureObjectSelectionDirect(sec, result.paraIdx, result.controlIdx, 'line');
      this.caret.hide();
      this.selectionRenderer.clear();
      this.renderPictureObjectSelection();
      this.eventBus.emit('picture-object-selection-changed', true);
    }
  } catch (err) {
    console.warn('[Connector] 연결선 생성 실패:', err);
  }
}

/** 연결선 드로잉 모드 종료 */
export function exitConnectorDrawingMode(this: any): void {
  this.connectorDrawingMode = false;
  this.connectorStartRef = null;
  removeConnectorPreview.call(this);
  removeConnectionPointOverlay.call(this);
  this.container.style.cursor = '';
}

/** 화면 점 → 쪽 번호와 그 쪽 기준 좌표(page px). `pageIdx` 를 주면 그 쪽 기준으로 잰다. */
function clientToPage(this: any, clientX: number, clientY: number, pageIdx?: number): { pi: number; x: number; y: number } | null {
  const sc = this.container.querySelector('#scroll-content');
  if (!sc) return null;
  const zoom = this.viewportManager.getZoom();
  const cr = sc.getBoundingClientRect();
  const cx = clientX - cr.left;
  const cy = clientY - cr.top;
  const pi = pageIdx ?? this.virtualScroll.getPageAtPoint(cx, cy);
  const po = this.virtualScroll.getPageOffset(pi);
  const pl = this.virtualScroll.getPageLeftResolved(pi, sc.clientWidth);
  return { pi, x: (cx - pl) / zoom, y: (cy - po) / zoom };
}

/** 연결점이 없는 자유 끝점 (SubjectID 0 = 이어지지 않음) */
function freePoint(x: number, y: number): ConnectionPoint {
  return { x, y, index: 0, sec: -1, ppi: -1, ci: -1, instanceId: 0 };
}

/**
 * [doogle] 연결선 모드의 마우스 누름. 한컴처럼 **끌어서** 그린다 — 누른 자리에서 놓은 자리까지. 누르기·누르기(두 번
 * 눌러 잇기)도 그대로 된다. 연결점이 가까우면 그 점에 붙이고, 없으면 자유 끝점이다. 예전에는 누르기 두 번만 됐고,
 * 시작·끝을 연결점에서 못 찾으면 아무것도 안 만든 채 모드만 남거나 끝났다.
 */
export function connectorPointerDown(this: any, e: MouseEvent): void {
  if (!this.connectorStartRef) {
    const p = clientToPage.call(this, e.clientX, e.clientY);
    if (!p) return;
    const cp = findNearestConnectionPoint.call(this, p.pi, p.x, p.y, 15);
    const start = cp ?? freePoint(p.x, p.y);
    this.connectorStartRef = { sec: start.sec, ppi: start.ppi, ci: start.ci, index: start.index, x: start.x, y: start.y, pageIdx: p.pi };
    const downX = e.clientX, downY = e.clientY;
    const onUp = (ev: MouseEvent) => {
      if (!this.connectorDrawingMode || !this.connectorStartRef) return;
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) < 4) return; // 누르기만 — 두 번째 누름을 기다린다
      completeConnectorAt.call(this, ev.clientX, ev.clientY);
    };
    document.addEventListener('mouseup', onUp, { once: true });
    return;
  }
  completeConnectorAt.call(this, e.clientX, e.clientY);
}

function completeConnectorAt(this: any, clientX: number, clientY: number): void {
  const ref = this.connectorStartRef;
  if (!ref) return;
  const pageIdx: number = ref.pageIdx;
  const p = clientToPage.call(this, clientX, clientY, pageIdx);
  if (p) {
    const cp = findNearestConnectionPoint.call(this, pageIdx, p.x, p.y, 15,
      ref.ppi >= 0 ? { sec: ref.sec, ppi: ref.ppi, ci: ref.ci } : undefined);
    const end = cp ?? freePoint(p.x, p.y);
    if (Math.hypot(end.x - ref.x, end.y - ref.y) >= 1) {
      finishConnectorDrawing.call(this, { ...ref, instanceId: 0 } as ConnectionPoint, { ...end, instanceId: 0 }, this.connectorType, pageIdx);
    }
  }
  exitConnectorDrawingMode.call(this);
}
