/**
 * [doogle 공유] 다른 참여자의 캐럿·선택 영역을 그린다 — 사람마다 색, 캐럿 위에 이름표.
 *
 * 본문과 (경로 없는) 한 겹 표 칸 안 위치만 그린다. 머리말·각주 안이나 여러 겹 표 안이면 숨긴다.
 * 위치 → 좌표는 엔진(getCursorRect·getSelectionRects)이 계산하므로 문서가 바뀌거나 확대·스크롤되면
 * render() 를 다시 부르면 된다.
 */

import type { CursorRect, DocumentPosition, SelectionRect } from '../core/types.ts';

/** 선에 실리는 위치 — DocumentPosition 에서 위치를 정하는 숫자만 */
export interface WirePosition {
  sectionIndex: number;
  paragraphIndex: number;
  charOffset: number;
  parentParaIndex?: number;
  controlIndex?: number;
  cellIndex?: number;
  cellParaIndex?: number;
}

export interface RemoteCursorGeometryHost {
  /** 그림을 얹을 곳(#scroll-content) — 없으면 그리지 않는다 */
  scrollContent(): HTMLElement | null;
  zoom(): number;
  pageOffset(pageIndex: number): number;
  pageLeft(pageIndex: number): number;
}

export interface RemoteCursorBridge {
  getCursorRect(sec: number, para: number, off: number): CursorRect;
  getCursorRectInCell(sec: number, ppi: number, ci: number, cei: number, cpi: number, off: number): CursorRect;
  getSelectionRects(sec: number, sp: number, so: number, ep: number, eo: number): SelectionRect[];
  getSelectionRectsInCell(sec: number, ppi: number, ci: number, cei: number, scp: number, so: number, ecp: number, eo: number): SelectionRect[];
}

export interface RemotePeerCursor {
  clientId: string;
  name: string;
  pos: WirePosition | null;
  anchor: WirePosition | null;
}

const PALETTE = ['#e5484d', '#0b8a5f', '#7c3aed', '#d97706', '#0284c7', '#db2777', '#4d7c0f', '#b45309'];

/** clientId 마다 늘 같은 색 */
export function peerColor(clientId: string): string {
  let h = 0;
  for (let i = 0; i < clientId.length; i++) h = (h * 31 + clientId.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e7 ? v : undefined);

/** 받은 값을 믿지 않는다 — 숫자만 골라 담는다 */
export function sanitizeWirePosition(v: unknown): WirePosition | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const sectionIndex = num(o.sectionIndex);
  const paragraphIndex = num(o.paragraphIndex);
  const charOffset = num(o.charOffset);
  if (sectionIndex === undefined || paragraphIndex === undefined || charOffset === undefined) return null;
  const out: WirePosition = { sectionIndex, paragraphIndex, charOffset };
  const cell = [num(o.parentParaIndex), num(o.controlIndex), num(o.cellIndex), num(o.cellParaIndex)];
  if (cell.every((x) => x !== undefined)) {
    [out.parentParaIndex, out.controlIndex, out.cellIndex, out.cellParaIndex] = cell as number[];
  }
  return out;
}

/** 내 위치를 선에 실을 모양으로 — 그릴 수 없는 곳(여러 겹 표 등)이면 null */
export function toWirePosition(pos: DocumentPosition): WirePosition | null {
  if ((pos.cellPath?.length ?? 0) > 1) return null;
  const out: WirePosition = { sectionIndex: pos.sectionIndex, paragraphIndex: pos.paragraphIndex, charOffset: pos.charOffset };
  if (pos.parentParaIndex !== undefined) {
    if (pos.controlIndex === undefined || pos.cellIndex === undefined || pos.cellParaIndex === undefined) return null;
    out.parentParaIndex = pos.parentParaIndex;
    out.controlIndex = pos.controlIndex;
    out.cellIndex = pos.cellIndex;
    out.cellParaIndex = pos.cellParaIndex;
  }
  return out;
}

const inCell = (p: WirePosition) => p.parentParaIndex !== undefined;
const sameCell = (a: WirePosition, b: WirePosition) => a.sectionIndex === b.sectionIndex && a.parentParaIndex === b.parentParaIndex
  && a.controlIndex === b.controlIndex && a.cellIndex === b.cellIndex;

function ordered(a: WirePosition, b: WirePosition): [WirePosition, WirePosition] {
  const pa = inCell(a) ? a.cellParaIndex! : a.paragraphIndex;
  const pb = inCell(b) ? b.cellParaIndex! : b.paragraphIndex;
  if (pa < pb || (pa === pb && a.charOffset <= b.charOffset)) return [a, b];
  return [b, a];
}

export class RemoteCursorLayer {
  private layer: HTMLDivElement;
  private peers = new Map<string, RemotePeerCursor>();
  private lastSignature = '';

  constructor(private bridge: RemoteCursorBridge, private host: RemoteCursorGeometryHost) {
    this.layer = document.createElement('div');
    this.layer.className = 'share-remote-cursors';
    this.layer.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;z-index:9;';
  }

  setPeer(p: RemotePeerCursor): void {
    this.peers.set(p.clientId, { ...p });
  }

  getPeer(clientId: string): RemotePeerCursor | undefined {
    return this.peers.get(clientId);
  }

  /** 위치만 고친다(편집에 따라 옮길 때) */
  forEachPosition(fn: (pos: WirePosition) => void): void {
    for (const p of this.peers.values()) {
      if (p.pos) fn(p.pos);
      if (p.anchor) fn(p.anchor);
    }
  }

  removePeer(clientId: string): void {
    this.peers.delete(clientId);
  }

  render(): void {
    const sc = this.host.scrollContent();
    if (!sc) return;
    if (this.layer.parentElement !== sc) sc.appendChild(this.layer);
    const zoom = this.host.zoom();
    const parts: { html: string; sig: string }[] = [];
    for (const p of this.peers.values()) {
      const drawn = this.drawPeer(p, zoom);
      if (drawn) parts.push(drawn);
    }
    const sig = parts.map((x) => x.sig).join('|');
    if (sig === this.lastSignature) return;
    this.lastSignature = sig;
    this.layer.innerHTML = parts.map((x) => x.html).join('');
  }

  dispose(): void {
    this.peers.clear();
    this.layer.remove();
  }

  private drawPeer(p: RemotePeerCursor, zoom: number): { html: string; sig: string } | null {
    if (!p.pos) return null;
    const color = peerColor(p.clientId);
    let caret: CursorRect;
    try {
      caret = this.caretRect(p.pos);
    } catch {
      return null; // 그 자리가 지금 문서에 없다(곧 새 위치가 온다)
    }
    let sel: SelectionRect[] = [];
    if (p.anchor && (p.anchor.charOffset !== p.pos.charOffset || p.anchor.paragraphIndex !== p.pos.paragraphIndex
      || p.anchor.cellParaIndex !== p.pos.cellParaIndex)) {
      try { sel = this.selectionRects(p.anchor, p.pos); } catch { sel = []; }
    }
    const box = (pageIndex: number, x: number, y: number) => [this.host.pageLeft(pageIndex) + x * zoom, this.host.pageOffset(pageIndex) + y * zoom];
    const out: string[] = [];
    const sigs: string[] = [];
    for (const r of sel) {
      const [l, t] = box(r.pageIndex, r.x, r.y);
      const w = r.width * zoom;
      const h = r.height * zoom;
      sigs.push(`${l.toFixed(1)},${t.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`);
      out.push(`<div style="position:absolute;left:${l}px;top:${t}px;width:${w}px;height:${h}px;background:${color};opacity:.18"></div>`);
    }
    const [cl, ct] = box(caret.pageIndex, caret.x, caret.y);
    const ch = Math.max(8, caret.height * zoom);
    sigs.push(`${p.clientId},${p.name},${cl.toFixed(1)},${ct.toFixed(1)},${ch.toFixed(1)}`);
    const name = escapeHtml(p.name || '참여자');
    out.push(
      `<div class="share-remote-caret" data-client="${escapeHtml(p.clientId)}" style="position:absolute;left:${cl - 1}px;top:${ct}px;width:2px;height:${ch}px;background:${color}">`
      + `<div style="position:absolute;left:0;bottom:100%;transform:translateY(-1px);background:${color};color:#fff;font:600 11px/1.5 system-ui,sans-serif;`
      + `padding:0 5px;border-radius:3px 3px 3px 0;white-space:nowrap;max-width:160px;overflow:hidden;text-overflow:ellipsis">${name}</div></div>`,
    );
    return { html: out.join(''), sig: sigs.join(';') };
  }

  private caretRect(p: WirePosition): CursorRect {
    if (inCell(p)) {
      return this.bridge.getCursorRectInCell(p.sectionIndex, p.parentParaIndex!, p.controlIndex!, p.cellIndex!, p.cellParaIndex!, p.charOffset);
    }
    return this.bridge.getCursorRect(p.sectionIndex, p.paragraphIndex, p.charOffset);
  }

  private selectionRects(a: WirePosition, b: WirePosition): SelectionRect[] {
    if (a.sectionIndex !== b.sectionIndex) return [];
    if (!inCell(a) && !inCell(b)) {
      const [s, e] = ordered(a, b);
      return this.bridge.getSelectionRects(s.sectionIndex, s.paragraphIndex, s.charOffset, e.paragraphIndex, e.charOffset);
    }
    if (inCell(a) && inCell(b) && sameCell(a, b)) {
      const [s, e] = ordered(a, b);
      return this.bridge.getSelectionRectsInCell(s.sectionIndex, s.parentParaIndex!, s.controlIndex!, s.cellIndex!, s.cellParaIndex!, s.charOffset, e.cellParaIndex!, e.charOffset);
    }
    return [];
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
