/**
 * [doogle 공유] WasmBridge 의 문서 변경 호출을 가로채 op 로 묶고, 남의 op 를 다시 실행한다.
 *
 * 이 지점을 고른 이유: 편집 명령(command.ts)은 3천 줄이 넘고 실행 취소·병합·스냅샷이 얽혀 있지만,
 * 문서를 실제로 바꾸는 길은 모두 WasmBridge 의 변경 메서드(mutation-method-registry.ts 가 전수
 * 관리한다)를 지난다. 같은 상태에 같은 호출을 같은 순서로 하면 같은 문서가 된다.
 *
 * 한 동기 실행 구간(사용자 동작 하나)의 호출들을 마이크로태스크 끝에서 op 하나로 묶는다.
 * 다른 컴퓨터에서 같은 뜻으로 다시 실행할 수 없는 호출(엔진 스냅샷 되살리기, 내부 클립보드
 * 붙여넣기 등)이 섞이면 그 묶음은 결과 문서 전체(`doc` op)로 보낸다.
 */

import { MUTATING_METHODS } from '../core/mutation-method-registry.ts';
import { decodeArg, encodeArg, type BridgeCall, type ShareOp } from './op-codec.ts';

/** 문서를 바꾸지만 인자만으로는 다른 컴퓨터에서 재현할 수 없는 호출 — 결과 문서 전체를 보낸다 */
export const NON_PORTABLE_METHODS: ReadonlySet<string> = new Set([
  // 이 컴퓨터의 엔진 저장소(스냅샷·삭제 조각·구역 원본·그림 변환 저널)를 id 로 가리킨다
  'restoreSnapshot', 'restoreDeleteFragment', 'restoreSectionRaw', 'swapPictureTransform',
  // 이 컴퓨터의 내부 클립보드 내용을 붙인다
  'pasteInternal', 'pasteInternalInCell', 'pasteInternalInCellByPath', 'pasteControl',
]);

export interface RecorderHost {
  /** 내 편집이 문서를 바꾸기 직전(묶음의 첫 호출) */
  beforeLocalMutation(): void;
  /** 내 편집 묶음 하나가 끝났다 */
  onLocalOp(op: ShareOp): void;
  /** 이식할 수 없는 묶음 — 지금 문서 전체를 op 로 */
  exportDocOp(): ShareOp;
  /** 남의 op 를 다시 실행하기 직전 호출 하나마다(내 캐럿 위치 보정용) */
  beforeReplayCall?(m: string, args: unknown[]): void;
  /** 내 편집 호출 하나가 실행되기 직전(남의 캐럿 위치 보정용) */
  beforeLocalCall?(m: string, args: unknown[]): void;
}

type AnyFn = (...args: unknown[]) => unknown;

/**
 * 남의 op 에서 실행해도 되는 호출 — 문서 편집 메서드뿐이다. 그 밖의 브리지 메서드(문서 열기·새 문서·
 * 스냅샷·암호 설정 등)는 편집 링크를 가진 사람이라도 남의 컴퓨터에서 부르게 할 수 없다.
 */
const REPLAYABLE_METHODS: ReadonlySet<string> = new Set(MUTATING_METHODS.filter((m) => !NON_PORTABLE_METHODS.has(m)));

/** 이 op 의 호출이 모두 실행해도 되는 것인가 — 하나라도 아니면 op 전체를 실행하지 않는다 */
export function isReplayableCalls(op: Extract<ShareOp, { k: 'calls' }>): boolean {
  return op.calls.every((c) => REPLAYABLE_METHODS.has(c.m));
}

export class OpRecorder {
  private readonly bridge: Record<string, unknown>;
  private readonly host: RecorderHost;
  private readonly originals = new Map<string, AnyFn>();
  private batch: BridgeCall[] | null = null;
  private tainted = false;
  private silentDepth = 0;
  private installed = false;
  private paused = 0;

  constructor(bridge: object, host: RecorderHost) {
    this.bridge = bridge as Record<string, unknown>;
    this.host = host;
  }

  install(): void {
    if (this.installed) return;
    this.installed = true;
    const names = new Set<string>([...MUTATING_METHODS, ...NON_PORTABLE_METHODS]);
    for (const name of names) {
      const original = this.bridge[name];
      if (typeof original !== 'function') continue;
      const bound = (original as AnyFn).bind(this.bridge);
      this.originals.set(name, bound);
      // 인스턴스 자기 속성으로 덮는다 — 원형(prototype)은 건드리지 않아 다른 문서 탭은 그대로다
      Object.defineProperty(this.bridge, name, {
        configurable: true,
        writable: true,
        value: (...args: unknown[]) => this.intercept(name, bound, args),
      });
    }
  }

  uninstall(): void {
    if (!this.installed) return;
    this.flush();
    for (const name of this.originals.keys()) delete this.bridge[name];
    this.originals.clear();
    this.installed = false;
  }

  /** 기록하지 않고 실행한다(동기화 엔진의 스냅샷 되살리기·남의 op 재실행) */
  silently<T>(fn: () => T): T {
    this.silentDepth++;
    try { return fn(); } finally { this.silentDepth--; }
  }

  /** 기록을 잠시 멈춘다(문서를 통째로 갈아 끼우는 동안 등) */
  pause(): () => void {
    this.paused++;
    let done = false;
    return () => { if (!done) { done = true; this.paused--; } };
  }

  /** op 를 다시 실행한다. 문서 통째 op 는 여기서 다루지 않는다(앱이 문서를 다시 연다). */
  replayCalls(op: Extract<ShareOp, { k: 'calls' }>, opts: { track?: boolean; onCall?: (m: string, args: unknown[]) => void } = {}): void {
    const bad = op.calls.find((c) => !REPLAYABLE_METHODS.has(c.m));
    if (bad) throw new Error(`허용하지 않는 편집 호출: ${String(bad.m).slice(0, 60)}`);
    this.silently(() => {
      for (const call of op.calls) {
        const fn = this.originals.get(call.m);
        if (typeof fn !== 'function') throw new Error(`알 수 없는 편집 호출: ${call.m}`);
        const args = call.a.map(decodeArg);
        if (opts.track) this.host.beforeReplayCall?.(call.m, args);
        opts.onCall?.(call.m, args);
        fn(...args);
      }
    });
  }

  /** 아직 보내지 않은 묶음을 지금 보낸다 */
  flush(): void {
    const batch = this.batch;
    if (!batch) return;
    const tainted = this.tainted;
    this.batch = null;
    this.tainted = false;
    if (batch.length === 0 && !tainted) return;
    this.host.onLocalOp(tainted ? this.host.exportDocOp() : { k: 'calls', calls: batch });
  }

  private intercept(name: string, original: AnyFn, args: unknown[]): unknown {
    if (this.silentDepth > 0 || this.paused > 0) return original(...args);
    if (!this.batch) {
      this.host.beforeLocalMutation();
      this.batch = [];
      queueMicrotask(() => this.flush());
    }
    if (NON_PORTABLE_METHODS.has(name)) {
      this.tainted = true;
    } else if (!this.tainted) {
      const encoded: unknown[] = [];
      for (const arg of args) {
        const enc = encodeArg(arg);
        if (!enc.ok) { this.tainted = true; break; }
        encoded.push(enc.value);
      }
      if (!this.tainted) this.batch.push({ m: name, a: encoded });
    }
    try { this.host.beforeLocalCall?.(name, args); } catch { /* 표시용 — 편집을 막지 않는다 */ }
    // 호출이 실패해도 기록은 남긴다 — 다른 참여자에게서도 같은 상태에서 같게 실패한다
    return original(...args);
  }
}
