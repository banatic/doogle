/**
 * [doogle 공유] 편집 연산(op)의 모양과 인자 직렬화.
 *
 * 공유 편집에서 한 사람의 편집 하나는 "문서를 바꾸는 WasmBridge 호출 묶음"이다.
 * 서버는 내용을 보지 않고 순서만 매기고, 모든 참여자가 같은 순서로 다시 실행한다.
 *
 * - `calls` op: 이식 가능한 호출 목록 — 메서드 이름과 인자(JSON + 바이트는 base64)
 * - `doc`   op: 이식할 수 없는 편집(엔진 스냅샷 되살리기로 하는 실행 취소, 그림 크기 조절,
 *               내부 클립보드 붙여넣기 등)은 결과 문서 전체를 보낸다
 */

export interface BridgeCall {
  /** WasmBridge 메서드 이름 */
  m: string;
  /** 인자 — encodeArg 로 바꾼 값 */
  a: unknown[];
}

export type ShareOp =
  | { k: 'calls'; calls: BridgeCall[] }
  | { k: 'doc'; format: 'hwp' | 'hwpx'; b64: string };

const BYTES_TAG = '$b64';

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** 호출 인자를 JSON 으로 보낼 수 있게 바꾼다. 보낼 수 없으면 null(→ 문서 통째 op). */
export function encodeArg(value: unknown): { ok: true; value: unknown } | { ok: false } {
  if (value === undefined) return { ok: true, value: { $u: 1 } };
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return { ok: true, value };
  if (typeof value === 'number') return Number.isFinite(value) ? { ok: true, value } : { ok: false };
  if (value instanceof Uint8Array) return { ok: true, value: { [BYTES_TAG]: bytesToBase64(value) } };
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const enc = encodeArg(item);
      if (!enc.ok) return enc;
      out.push(enc.value);
    }
    return { ok: true, value: out };
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return { ok: false };
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const enc = encodeArg(item);
      if (!enc.ok) return enc;
      out[key] = enc.value;
    }
    // 우리 태그와 겹치는 평범한 객체는 보내지 않는다(되돌릴 때 헷갈린다)
    if (BYTES_TAG in out || '$u' in out) return { ok: false };
    return { ok: true, value: out };
  }
  return { ok: false };
}

export function decodeArg(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeArg);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj[BYTES_TAG] === 'string' && Object.keys(obj).length === 1) return base64ToBytes(obj[BYTES_TAG] as string);
    if (obj.$u === 1 && Object.keys(obj).length === 1) return undefined;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(obj)) {
      // '__proto__' 같은 이름도 그냥 자기 속성으로 — 원형을 바꾸지 않는다
      Object.defineProperty(out, key, { value: decodeArg(item), enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  return value;
}

export function isShareOp(value: unknown): value is ShareOp {
  if (!value || typeof value !== 'object') return false;
  const op = value as { k?: unknown; calls?: unknown; b64?: unknown; format?: unknown };
  if (op.k === 'calls') {
    return Array.isArray(op.calls) && op.calls.every((c) => c && typeof (c as BridgeCall).m === 'string' && Array.isArray((c as BridgeCall).a));
  }
  if (op.k === 'doc') return typeof op.b64 === 'string' && (op.format === 'hwp' || op.format === 'hwpx');
  return false;
}
