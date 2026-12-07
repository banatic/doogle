/**
 * [doogle 공유] 동시 편집 동기화 엔진 — 화면·네트워크와 무관한 순수 논리.
 *
 * 규칙: 서버가 매긴 순서(seq)가 정답이다. 모든 참여자는 op 를 seq 순서로 실행한다.
 *
 * 서버는 op 내용을 모르므로 위치를 고쳐 줄 수 없다. 대신 **낡은 문서를 기준으로 만든 op 는 거절**한다
 * (baseSeq < 서버 head). 그래서 받아들여진 op 는 언제나 바로 앞 문서 기준이라 위치가 정확하다.
 *
 * 내 편집은 바로 화면에 보이게 먼저 적용하고(낙관 적용) 한 번에 하나씩만 서버로 보낸다.
 * 확인(내 op 의 메아리) 전에 남의 op 가 오면:
 *   1. 확인된 상태(base 스냅샷 + 그 뒤 확인된 내 op)로 되돌리고
 *   2. 남의 op 를 적용하면서, 그 호출들에 맞춰 내 미확인 op 의 위치 인자를 고치고
 *   3. 고친 내 미확인 op 를 그 위에 다시 적용한다.
 * 보내 둔 op 는 서버가 거절할 것이므로(남의 op 가 먼저 seq 를 받았다) 거절이 오면 고친 것을 다시 보낸다.
 */

import type { BridgeCall, ShareOp } from './op-codec.ts';

export interface SyncDoc {
  /**
   * op 를 다시 실행한다(기록하지 않음). onCall 은 호출 하나하나가 **실행되기 직전**에 불린다.
   * 문서를 통째로 갈았으면 reloaded — 스냅샷 id 가 사라진다.
   */
  apply(op: ShareOp, origin: 'remote' | 'rebase', onCall?: (m: string, args: unknown[]) => void): { reloaded: boolean };
  /** 문서를 통째로 갈 때마다 1 씩 는다 — 그 전 스냅샷 id 는 쓸 수 없다 */
  readonly generation: number;
  save(): number;
  restore(id: number): void;
  discard(id: number): void;
}

export interface SyncTransport {
  /** 보내지 못했으면(연결 안 됨) false — 다시 붙을 때 resendPending 으로 보낸다 */
  send(msg: { clientOpId: string; baseSeq: number; op: ShareOp }): boolean | void;
}

export interface SyncHooks {
  /** 남의 op 를 적용하기 직전(미룬 쪽 나눔 마무리 등) */
  beforeRemote?(): void;
  /** 남의 op 를 적용했다(화면 갱신·캐럿 보정·실행 취소 기록 정리) */
  afterRemote?(info: { rebased: boolean; reloaded: boolean; count: number }): void;
  /** 남의 op 를 지금 적용하면 안 되는가(한글 조합 중, 끌기 중 등) — 그동안은 줄 세워 둔다 */
  isBusy?(): boolean;
  /** op 실행 실패(모두에게 같은 실패라 계속 간다) */
  onApplyError?(error: unknown, op: ShareOp, seq: number | null): void;
  /** 확인된 상태로 되돌아갈 수 없다(스냅샷이 사라짐 등) — 서버 문서를 다시 받아 맞춰야 한다 */
  onDesync?(reason: string): void;
  /**
   * 남의 호출(m, args)이 실행되기 직전, 내 미확인 호출 target 의 위치 인자를 그에 맞게 고친다(제자리 수정).
   * 없으면 고치지 않는다 — 그래도 모두 같은 문서가 되지만 내 글이 밀린 자리에 들어갈 수 있다.
   */
  transformCall?(target: BridgeCall, m: string, args: unknown[]): void;
}

export interface ServerOp {
  seq: number;
  clientId: string;
  clientOpId?: string;
  op: ShareOp;
}

interface Pending { clientOpId: string; op: ShareOp; sent: boolean }

type Inbound = { kind: 'op'; msg: ServerOp } | { kind: 'reject'; clientOpId: string; headSeq: number };

export class ShareSync {
  private id: string;
  /** 지금까지 내가 쓴 clientId 들 — 다시 붙으며 id 가 바뀌어도 예전 id 로 확인된 내 op 를 알아본다 */
  private myIds = new Set<string>();
  private doc: SyncDoc;
  private transport: SyncTransport;
  private hooks: SyncHooks;
  private head: number;
  private pending: Pending[] = [];
  /** 확인된 상태의 스냅샷 — 내 미확인 op 가 있는 동안만 쥔다 */
  private base: { id: number; gen: number; valid: boolean } | null = null;
  /** base 이후 확인된 내 op(남의 op 가 오면 base 위에 다시 쌓는다) */
  private confirmedSinceBase: ShareOp[] = [];
  private deferred: Inbound[] = [];
  /** 거절된 op 는 서버 head 가 이만큼 올 때까지(그 사이 op 를 다 받을 때까지) 다시 보내지 않는다 */
  private resendAfter: number | null = null;
  private nextOpNumber = 1;

  constructor(opts: { clientId: string; headSeq: number; doc: SyncDoc; transport: SyncTransport; hooks?: SyncHooks }) {
    this.id = opts.clientId;
    this.myIds.add(opts.clientId);
    this.head = opts.headSeq;
    this.doc = opts.doc;
    this.transport = opts.transport;
    this.hooks = opts.hooks ?? {};
  }

  get clientId(): string { return this.id; }

  /** 서버가 정해 준 clientId 로 바꾼다 */
  setClientId(id: string): void {
    if (!id) return;
    this.id = id;
    this.myIds.add(id);
  }

  /** 서버가 확인한 마지막 seq */
  get headSeq(): number { return this.head; }
  get pendingCount(): number { return this.pending.length; }
  /** 지금까지 만든 내 op 개수(clientOpId 의 마지막 번호) — 캐럿 위치가 어느 op 뒤인지 알린다 */
  get lastOpNumber(): number { return this.nextOpNumber - 1; }
  get deferredCount(): number { return this.deferred.length; }
  /** 지금 내 문서 = 서버 headSeq 상태인가(스냅샷 올리기 가능) */
  get settled(): boolean { return this.pending.length === 0 && this.deferred.length === 0; }

  /**
   * 내 편집이 문서를 바꾸기 **직전**에 부른다. 미확인 op 가 없으면 지금이 확인된 상태이므로
   * 되돌아올 자리를 잡아 둔다.
   */
  beforeLocalMutation(): void {
    if (this.pending.length === 0 && this.base === null) {
      this.base = { id: this.doc.save(), gen: this.doc.generation, valid: true };
      this.confirmedSinceBase = [];
    }
  }

  /** 내 편집 하나가 끝났다 — 차례가 되면 서버로 보낸다 */
  localOp(op: ShareOp): string {
    if (this.base === null) this.beforeLocalMutation();
    const clientOpId = `c:${this.nextOpNumber++}`;
    this.pending.push({ clientOpId, op, sent: false });
    this.pump();
    return clientOpId;
  }

  /** 서버에서 온 op(내 것의 메아리 포함) */
  receive(msg: ServerOp): void {
    this.inbound({ kind: 'op', msg });
  }

  /** 서버가 내 op 를 낡은 문서 기준이라 거절했다 */
  rejected(clientOpId: string, headSeq: number): void {
    this.inbound({ kind: 'reject', clientOpId, headSeq });
  }

  /**
   * 서버가 내 op 를 받지 않았다. storage-error·rate-limited 면 다시 보낼 수 있게 두고, 그 밖(너무 큼·잘못된 op·보기 전용)은
   * 영영 받지 않으므로 그 op 를 버린다 — 내 화면에는 그 편집이 남아 있으니 서버 문서로 다시 맞춰야 한다.
   */
  opFailed(clientOpId: string, code: string): void {
    const idx = this.pending.findIndex((p) => p.clientOpId === clientOpId);
    if (idx < 0) return;
    if (isRetryableOpError(code)) {
      this.pending[idx].sent = false;
      return;
    }
    this.pending.splice(idx, 1);
    this.hooks.onDesync?.(`op-${code}`);
  }

  /**
   * 문서를 서버 스냅샷(headSeq 상태)으로 다시 열었다. 확인 안 된 내 op 는 그 위에 다시 쌓아 보낸다
   * (위치가 조금 어긋날 수 있지만 모두에게 같은 결과가 된다).
   */
  resetAfterReload(headSeq: number): void {
    this.base = null; // 문서가 갈렸다 — 옛 스냅샷 id 는 이미 없다
    this.confirmedSinceBase = [];
    this.deferred = [];
    this.head = headSeq;
    this.resendAfter = null;
    if (this.pending.length > 0) {
      this.base = { id: this.doc.save(), gen: this.doc.generation, valid: true };
      for (const p of this.pending) {
        p.sent = false;
        this.safeApply(p.op, 'rebase', null);
      }
    }
    this.pump();
  }

  /** 바쁜 상태가 끝났을 때 부른다(조합 끝, 끌기 끝) — 줄 세운 것을 처리한다 */
  flushDeferred(): void {
    if (this.deferred.length === 0 || this.hooks.isBusy?.()) return;
    const batch = this.deferred;
    this.deferred = [];
    this.process(batch);
  }

  /**
   * 연결이 끊긴 뒤 다시 붙었다. 보내 둔 op 를 다시 보낸다 — 서버가 이미 받았다면 같은 clientOpId 라
   * 버리고(메아리는 따라잡기 목록에 온다), 못 받았다면 head 와 다르면 거절 → 고쳐서 다시 간다.
   */
  resendPending(): void {
    for (const p of this.pending) p.sent = false;
    this.resendAfter = null;
    this.pump();
  }

  dispose(): void {
    this.dropBase();
    this.pending = [];
    this.deferred = [];
    this.confirmedSinceBase = [];
  }

  private inbound(item: Inbound): void {
    const remote = item.kind === 'op' && this.isRemote(item.msg);
    if (this.deferred.length > 0 || (remote && this.hooks.isBusy?.())) {
      this.deferred.push(item);
      return;
    }
    this.process([item]);
  }

  /** 맨 앞 미확인 op 를 (아직 안 보냈고 보내도 되면) 보낸다 */
  private pump(): void {
    const first = this.pending[0];
    if (!first || first.sent || this.deferred.length > 0) return;
    if (this.resendAfter !== null && this.head < this.resendAfter) return;
    this.resendAfter = null;
    first.sent = true;
    if (this.transport.send({ clientOpId: first.clientOpId, baseSeq: this.head, op: first.op }) === false) first.sent = false;
  }

  private isRemote(msg: ServerOp): boolean {
    return !(this.myIds.has(msg.clientId) && msg.clientOpId !== undefined
      && this.pending.some((p) => p.clientOpId === msg.clientOpId));
  }

  private process(batch: Inbound[]): void {
    const remote: ServerOp[] = [];
    // 다시 붙으며 같은 seq 가 또 올 수 있다(미뤄 둔 것 + 따라잡기) — 이 묶음 안에서도 걸러 낸다
    let seen = this.head;
    for (const item of batch) {
      if (item.kind === 'reject') {
        if (remote.length) this.applyRemote(remote.splice(0));
        const p = this.pending.find((x) => x.clientOpId === item.clientOpId);
        if (p) { p.sent = false; this.resendAfter = Math.max(this.resendAfter ?? 0, item.headSeq); }
        continue;
      }
      const msg = item.msg;
      if (msg.seq <= this.head || msg.seq <= seen) continue;
      seen = msg.seq;
      if (!this.isRemote(msg)) {
        if (remote.length) this.applyRemote(remote.splice(0));
        this.head = msg.seq;
        this.confirmOwn(msg.clientOpId as string);
        continue;
      }
      remote.push(msg);
    }
    if (remote.length) this.applyRemote(remote);
    this.pump();
  }

  private confirmOwn(clientOpId: string): void {
    const idx = this.pending.findIndex((p) => p.clientOpId === clientOpId);
    if (idx < 0) return;
    const [done] = this.pending.splice(0, idx + 1).slice(-1);
    if (this.pending.length === 0) {
      this.dropBase();
      this.confirmedSinceBase = [];
    } else {
      this.confirmedSinceBase.push(done.op);
    }
  }

  /** 남의 호출이 실행되기 직전 — 내 미확인 op 의 위치를 고친다 */
  private transformPending = (m: string, args: unknown[]): void => {
    const t = this.hooks.transformCall;
    if (!t) return;
    for (const p of this.pending) {
      if (p.op.k !== 'calls') continue;
      for (const call of p.op.calls) t(call, m, args);
    }
  };

  private applyRemote(msgs: ServerOp[]): void {
    let reloaded = false;
    this.hooks.beforeRemote?.();
    if (this.pending.length === 0) {
      for (const msg of msgs) {
        this.head = msg.seq;
        reloaded = this.safeApply(msg.op, 'remote', msg.seq) || reloaded;
      }
      this.hooks.afterRemote?.({ rebased: false, reloaded, count: msgs.length });
      return;
    }
    // 확인된 상태 = base + (base 뒤 확인된 내 op) + (이번 남의 op)
    const steps: { op: ShareOp; origin: 'remote' | 'rebase'; seq: number | null }[] = [
      ...this.confirmedSinceBase.map((op) => ({ op, origin: 'rebase' as const, seq: null })),
      ...msgs.map((m) => ({ op: m.op, origin: 'remote' as const, seq: m.seq })),
    ];
    // 문서 통째 op 가 있으면 그 앞은 볼 필요가 없다 — 그 op 가 상태를 정한다
    let start = -1;
    for (let i = steps.length - 1; i >= 0; i--) if (steps[i].op.k === 'doc') { start = i; break; }
    let confirmedExact: boolean;
    if (start >= 0) {
      confirmedExact = true;
    } else if (this.baseUsable()) {
      try {
        this.doc.restore(this.base!.id);
      } catch (error) {
        // 확인된 상태로 못 돌아간다 — 이대로 쌓으면 남과 다른 문서가 된다
        this.base = null;
        this.hooks.onDesync?.(`restore-failed: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      confirmedExact = true;
      start = 0;
    } else {
      // base 가 없다 = 미확인 op 중에 문서 통째 op 가 있다 → 다시 쌓을 때 어차피 덮인다
      confirmedExact = false;
      start = 0;
    }
    for (let i = start; i < steps.length; i++) {
      const s = steps[i];
      if (this.safeApply(s.op, s.origin, s.seq, s.origin === 'remote' ? this.transformPending : undefined)) reloaded = true;
    }
    this.head = msgs[msgs.length - 1].seq;
    this.dropBase();
    // 새 확인 상태를 잡고, 고친 내 미확인 op 를 그 위에 다시 쌓는다
    this.base = { id: this.doc.save(), gen: this.doc.generation, valid: confirmedExact };
    this.confirmedSinceBase = [];
    for (const p of this.pending) {
      if (this.safeApply(p.op, 'rebase', null)) reloaded = true;
    }
    this.hooks.afterRemote?.({ rebased: true, reloaded, count: msgs.length });
  }

  private baseUsable(): boolean {
    return this.base !== null && this.base.valid && this.base.gen === this.doc.generation;
  }

  private dropBase(): void {
    if (this.base !== null && this.base.gen === this.doc.generation) {
      try { this.doc.discard(this.base.id); } catch { /* 이미 없다 */ }
    }
    this.base = null;
  }

  /** 실행하고 문서를 통째로 갈았는지 돌려준다 */
  private safeApply(op: ShareOp, origin: 'remote' | 'rebase', seq: number | null, onCall?: (m: string, args: unknown[]) => void): boolean {
    try {
      return this.doc.apply(op, origin, onCall).reloaded;
    } catch (error) {
      this.hooks.onApplyError?.(error, op, seq);
      return op.k === 'doc';
    }
  }
}

/** 잠깐 뒤 다시 보내면 받아 줄 오류(서버 저장 실패·보내는 속도 제한) */
export function isRetryableOpError(code: string): boolean {
  return code === 'storage-error' || code === 'rate-limited';
}
