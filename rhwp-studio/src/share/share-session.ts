/**
 * [doogle 공유] 문서 탭 하나의 공유 편집 세션 — 기록기·동기화 엔진·서버 연결·편집기를 잇는다.
 */

import type { WasmBridge } from '../core/wasm-bridge.ts';
import type { DocumentPosition } from '../core/types.ts';
import { bytesToBase64, base64ToBytes, isShareOp, type ShareOp } from './op-codec.ts';
import { OpRecorder } from './op-recorder.ts';
import { isRetryableOpError, ShareSync, type SyncDoc } from './share-sync.ts';
import { ShareClient, type DocFormat, type Peer, type ShareRole } from './share-client.ts';
import { clampBodyPosition, transformCallArgs, transformPosition, type ParaInfo } from './position-transform.ts';
import {
  RemoteCursorLayer, sanitizeWirePosition, toWirePosition,
  type RemoteCursorBridge, type RemoteCursorGeometryHost, type WirePosition,
} from './remote-cursors.ts';

/** 편집기(InputHandler)에서 세션이 쓰는 부분 */
export interface ShareEditorPort {
  isBusyForSharedEdit(): boolean;
  captureSharedEditPositions(): { pos: DocumentPosition; anchor: DocumentPosition | null; body: boolean };
  beforeSharedRemoteEdit(): void;
  afterSharedRemoteEdit(
    tracked: { pos: DocumentPosition; anchor: DocumentPosition | null; body: boolean },
    clamp: (pos: DocumentPosition) => void,
  ): void;
  /** 다른 참여자 캐럿을 그릴 자리·좌표 변환 */
  remoteCursorHost(): RemoteCursorGeometryHost;
  /** 보기 전용 링크 — 글 입력과 고치는 키를 막는다 */
  setSharedViewOnly(on: boolean): void;
}

export interface ShareSessionOptions {
  client: ShareClient;
  bridge: WasmBridge;
  editor: ShareEditorPort;
  /** 스냅샷을 연 뒤의 seq */
  headSeq: number;
  format: DocFormat;
  fileName: string;
  displayName: string;
  /** 남이 문서를 통째로 바꿨다(되돌리기 등) — 같은 탭에 다시 연다. 동기로 엔진 문서를 갈아야 한다. */
  reloadDocument(bytes: Uint8Array, format: DocFormat): void;
  onStatus?(s: ShareSessionStatus): void;
  /** 사용자에게 짧게 알린다 */
  notify?(message: string): void;
}

export interface ShareSessionStatus {
  connection: 'connecting' | 'online' | 'offline' | 'ended';
  role: ShareRole | null;
  peers: Peer[];
  pending: number;
  lastError?: string;
}

/** 내 캐럿을 이만큼마다 살펴 바뀌었으면 보낸다(서버는 초당 몇 번까지만 받는다) */
const PRESENCE_POLL_MS = 120;
/** 다른 사람 캐럿을 이만큼마다 다시 그린다(확대·스크롤·쪽 나눔이 바뀐 것 반영) */
const CURSOR_REPAINT_MS = 300;
/** 서버 저장 실패로 못 받은 op 를 다시 보내기까지 */
const STORAGE_RETRY_MS = 2000;

interface PresenceData { v: 1; name: string; pos: WirePosition | null; anchor: WirePosition | null; n: number }

function randomId(): string {
  const b = new Uint8Array(9);
  crypto.getRandomValues(b);
  return bytesToBase64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/*
 * 스냅샷 올리기는 하지 않는다. 내보낸 파일을 다시 열면 모델의 숨은 부분이 조금 달라져서, 중간 스냅샷으로
 * 들어온 사람은 처음부터 있던 사람과 다른 모델로 같은 op 를 실행하게 된다. 처음 스냅샷 + 모든 op 를
 * 따라 실행하면 모두 똑같은 모델이 된다(문서 통째 op 는 모두가 같은 바이트를 열므로 그 자체로 기준점).
 */

export class ShareSession {
  private readonly opts: ShareSessionOptions;
  private readonly recorder: OpRecorder;
  private readonly sync: ShareSync;
  private readonly paraInfo: ParaInfo;
  private generation = 0;
  private tracked: ReturnType<ShareEditorPort['captureSharedEditPositions']> | null = null;
  private status: ShareSessionStatus = { connection: 'connecting', role: null, peers: [], pending: 0 };
  private timers: ReturnType<typeof setInterval>[] = [];
  private restoreReserve: (() => void) | null = null;
  private disposed = false;
  private readonly cursors: RemoteCursorLayer;
  private lastPresenceSent = '';
  /** 참여자별로 받은 op 번호(clientOpId 의 끝 숫자) 중 가장 큰 것 */
  private peerOpSeen = new Map<string, number>();
  /** 아직 받지 않은 op 뒤의 캐럿 위치 — 그 op 가 오면 쓴다 */
  private presenceWaiting = new Map<string, PresenceData>();
  /** 서버가 준 재접속 증표 — 다시 붙을 때 같은 clientId 를 돌려받는다 */
  private resume = '';
  /** welcome 을 받았다(그 전에는 op 를 보내지 않는다) */
  private welcomed = false;
  /** 서버 문서로 다시 맞추는 중 */
  private resyncing: Promise<void> | null = null;
  /** 보기 전용에서 막은 편집을 되돌릴 스냅샷 */
  private viewRevert: number | null = null;
  private viewNoticeShown = false;

  constructor(opts: ShareSessionOptions) {
    this.opts = opts;
    const bridge = opts.bridge;
    this.paraInfo = {
      paragraphLength: (s, p) => bridge.getParagraphLength(s, p),
      paragraphCount: (s) => bridge.getParagraphCount(s),
      sectionCount: () => bridge.getSectionCount(),
    };

    this.recorder = new OpRecorder(bridge, {
      beforeLocalMutation: () => {
        if (this.status.role === 'view') {
          if (this.viewRevert === null) this.viewRevert = this.recorder.silently(() => bridge.saveSnapshot());
          return;
        }
        this.sync.beforeLocalMutation();
      },
      onLocalOp: (op) => {
        if (this.status.role === 'view') { this.revertViewEdit(); return; }
        this.sync.localOp(op);
        this.emitStatus();
        this.repaintCursors();
      },
      exportDocOp: () => this.exportDocOp(),
      beforeLocalCall: (m, args) => this.moveRemoteCursors(m, args),
      beforeReplayCall: (m, args) => {
        this.moveRemoteCursors(m, args);
        const t = this.tracked;
        if (!t?.body) return;
        transformPosition(t.pos, m, args, this.paraInfo);
        if (t.anchor) transformPosition(t.anchor, m, args, this.paraInfo);
      },
    });

    const session = this;
    const doc: SyncDoc = {
      get generation() { return session.generation; },
      apply: (op, origin, onCall) => {
        if (op.k === 'calls') {
          this.recorder.replayCalls(op, { track: origin === 'remote', onCall });
          return { reloaded: false };
        }
        this.reloadSilently(base64ToBytes(op.b64), op.format);
        return { reloaded: true };
      },
      save: () => this.recorder.silently(() => bridge.saveSnapshot()),
      restore: (id) => this.recorder.silently(() => bridge.restoreSnapshot(id)),
      discard: (id) => this.recorder.silently(() => bridge.discardSnapshot(id)),
    };

    this.sync = new ShareSync({
      clientId: randomId(),
      headSeq: opts.headSeq,
      doc,
      transport: {
        send: (msg) => {
          if (!this.welcomed || this.status.role === 'view') return false;
          return opts.client.sendOp(msg);
        },
      },
      hooks: {
        isBusy: () => opts.editor.isBusyForSharedEdit(),
        beforeRemote: () => this.recorder.silently(() => opts.editor.beforeSharedRemoteEdit()),
        afterRemote: () => {
          this.refreshEditor();
          this.emitStatus();
          this.repaintCursors();
        },
        transformCall: (target, m, args) => transformCallArgs(target, m, args, this.paraInfo),
        onApplyError: (error, _op, seq) => {
          console.warn(`[share] 편집 ${seq ?? '(다시 쌓기)'} 적용 실패 — 모든 참여자에게 같다`, error);
        },
        onDesync: (reason) => {
          console.warn('[share] 서버 문서와 어긋남 — 다시 맞춘다:', reason);
          void this.resync(true);
        },
      },
    });
    this.cursors = new RemoteCursorLayer(bridge as unknown as RemoteCursorBridge, opts.editor.remoteCursorHost());
  }

  start(): void {
    this.reserveSnapshotSlot();
    this.recorder.install();
    const { client } = this.opts;
    client.connect({
      identity: () => ({ clientId: this.sync.clientId, resume: this.resume }),
      name: this.opts.displayName,
      afterSeq: () => this.sync.headSeq,
    }, {
      onWelcome: ({ role, peers, clientId, resume }) => {
        this.sync.setClientId(clientId);
        if (resume) this.resume = resume;
        this.welcomed = true;
        this.status.role = role;
        this.status.peers = peers.filter((p) => p.clientId !== clientId);
        this.opts.editor.setSharedViewOnly(role === 'view');
        this.sync.resendPending();
        this.lastPresenceSent = ''; // 다시 붙었다 — 내 위치를 다시 알린다
        this.emitStatus();
      },
      onReject: (clientOpId, headSeq) => {
        this.withTracking(() => this.sync.rejected(clientOpId, headSeq));
      },
      onOp: (msg) => {
        // 다시 맞추는 중이면 옛 연결로 오는 op 는 버린다 — 새 연결이 빠짐없이 다시 준다
        if (!this.welcomed || this.resyncing) return;
        if (!isShareOp(msg.op)) { console.warn('[share] 모르는 편집 형식', msg.seq); return; }
        this.withTracking(() => this.sync.receive(msg));
        this.notePeerOp(msg.clientId, msg.clientOpId);
      },
      onOpError: (clientOpId, code) => {
        if (isRetryableOpError(code)) {
          this.sync.opFailed(clientOpId, code);
          this.timers.push(setTimeout(() => this.sync.resendPending(), STORAGE_RETRY_MS) as unknown as ReturnType<typeof setInterval>);
          return;
        }
        if (code === 'too-large') this.opts.notify?.('편집 하나가 너무 커서 공유 서버가 받지 않았습니다. 서버 문서로 다시 맞춥니다.');
        this.sync.opFailed(clientOpId, code);
      },
      onOutOfDate: () => this.resync(false),
      onPresence: (clientId, data) => this.receivePresence(clientId, data),
      onPeerJoin: (p) => {
        if (p.clientId === this.sync.clientId) return;
        this.status.peers = [...this.status.peers.filter((x) => x.clientId !== p.clientId), p];
        this.lastPresenceSent = ''; // 새로 온 사람에게 내 위치를 알린다
        this.emitStatus();
      },
      onPeerLeave: (p) => {
        this.status.peers = this.status.peers.filter((x) => x.clientId !== p.clientId);
        this.cursors.removePeer(p.clientId);
        this.presenceWaiting.delete(p.clientId);
        this.repaintCursors();
        this.emitStatus();
      },
      onStatus: (s) => {
        if (s !== 'online') this.welcomed = false;
        this.status.connection = s;
        this.emitStatus();
      },
      onError: (code, message) => { this.status.lastError = message ?? code; this.emitStatus(); },
    });
    // 조합·끌기가 끝나면 미뤄 둔 남의 편집을 적용한다
    this.timers.push(setInterval(() => {
      if (this.sync.deferredCount > 0) this.withTracking(() => this.sync.flushDeferred());
    }, 150));
    this.timers.push(setInterval(() => this.maybeSendPresence(), PRESENCE_POLL_MS));
    this.timers.push(setInterval(() => this.repaintCursors(), CURSOR_REPAINT_MS));
  }

  get role(): ShareRole | null { return this.status.role; }
  get currentStatus(): ShareSessionStatus { return { ...this.status, peers: [...this.status.peers] }; }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of this.timers) { clearInterval(t); clearTimeout(t); }
    this.timers = [];
    this.recorder.uninstall();
    this.sync.dispose();
    this.cursors.dispose();
    this.opts.client.close();
    this.opts.editor.setSharedViewOnly(false);
    if (this.viewRevert !== null) {
      try { this.opts.bridge.discardSnapshot(this.viewRevert); } catch { /* 이미 없다 */ }
      this.viewRevert = null;
    }
    this.restoreReserve?.();
    this.restoreReserve = null;
  }

  private withTracking(fn: () => void): void {
    this.tracked = this.opts.editor.captureSharedEditPositions();
    try { fn(); } finally { this.tracked = null; }
  }

  /** 남의 편집·다시 맞추기 뒤 편집기 화면·캐럿·실행 취소 기록을 정리한다(그 안의 엔진 호출은 기록하지 않는다) */
  private refreshEditor(): void {
    const tracked = this.tracked ?? this.opts.editor.captureSharedEditPositions();
    this.recorder.silently(() => {
      this.opts.editor.afterSharedRemoteEdit(tracked, (pos) => { clampBodyPosition(pos, this.paraInfo); });
    });
  }

  /** 문서를 통째로 다시 연다(기록하지 않는다). 스냅샷 id 가 모두 사라진다. */
  private reloadSilently(bytes: Uint8Array, format: DocFormat): void {
    const resume = this.recorder.pause();
    try {
      this.opts.reloadDocument(bytes, format);
    } finally { resume(); }
    this.generation++;
    this.viewRevert = null;
  }

  /** 보기 전용 — 막지 못하고 들어간 편집(메뉴·붙여넣기 등)을 되돌린다 */
  private revertViewEdit(): void {
    const id = this.viewRevert;
    this.viewRevert = null;
    if (id !== null) {
      try {
        this.recorder.silently(() => { this.opts.bridge.restoreSnapshot(id); this.opts.bridge.discardSnapshot(id); });
      } catch (error) {
        console.warn('[share] 보기 전용 되돌리기 실패 — 서버 문서로 다시 맞춘다', error);
        void this.resync(true);
        return;
      }
      this.refreshEditor();
    }
    if (!this.viewNoticeShown) {
      this.viewNoticeShown = true;
      this.opts.notify?.('보기 전용 링크입니다. 문서를 고칠 수 없습니다.');
    }
  }

  /**
   * 서버 문서로 다시 맞춘다 — 스냅샷을 새로 받아 열고, 확인 안 된 내 편집은 그 위에 다시 쌓는다.
   * reconnect 면 지금 연결을 끊어 처음부터 따라잡게 한다(옛 연결로 온 op 는 새 기준과 맞지 않는다).
   */
  private resync(reconnect: boolean): Promise<void> {
    if (this.resyncing) return this.resyncing;
    const run = async () => {
      this.status.lastError = '서버 문서로 다시 맞추는 중';
      this.emitStatus();
      const snap = await this.opts.client.fetchSnapshot();
      if (this.disposed) return;
      this.reloadSilently(snap.bytes, snap.format);
      this.sync.resetAfterReload(snap.seq);
      this.refreshEditor();
      this.status.lastError = undefined;
      this.emitStatus();
      if (reconnect) this.opts.client.restart();
    };
    this.resyncing = run()
      .catch((error) => {
        console.warn('[share] 다시 맞추기 실패', error);
        this.status.lastError = error instanceof Error ? error.message : String(error);
        this.emitStatus();
        if (reconnect) this.opts.client.restart();
      })
      .finally(() => { this.resyncing = null; });
    return this.resyncing;
  }

  private exportDocOp(): ShareOp {
    const bytes = this.exportBytes();
    return { k: 'doc', format: this.opts.format, b64: bytesToBase64(bytes) };
  }

  private exportBytes(): Uint8Array {
    const bridge = this.opts.bridge;
    return this.recorder.silently(() => (this.opts.format === 'hwpx' ? bridge.exportHwpx() : bridge.exportHwp()));
  }

  /** 엔진 스냅샷 저장소에서 한 칸을 동기화용으로 뺀다(실행 취소 예산이 그만큼 준다) */
  private reserveSnapshotSlot(): void {
    const bridge = this.opts.bridge as unknown as { snapshotReserve?: number };
    const own = Object.getOwnPropertyDescriptor(bridge, 'snapshotReserve');
    const read = own?.get ? own.get.bind(bridge) : null;
    const plain = own && !own.get ? Number(own.value) || 0 : Number(bridge.snapshotReserve) || 0;
    Object.defineProperty(bridge, 'snapshotReserve', {
      configurable: true,
      enumerable: true,
      get: () => (read ? Number(read()) || 0 : plain) + 1,
      set: (v: number) => { Object.defineProperty(bridge, 'snapshotReserve', { configurable: true, enumerable: true, writable: true, value: v }); },
    });
    this.restoreReserve = () => {
      if (own) Object.defineProperty(bridge, 'snapshotReserve', own);
      else delete (bridge as Record<string, unknown>).snapshotReserve;
    };
  }

  // ─── 캐럿 공유 ───────────────────────────────────────

  private maybeSendPresence(): void {
    if (this.status.connection !== 'online' || !this.welcomed) return;
    let pos: WirePosition | null = null;
    let anchor: WirePosition | null = null;
    try {
      const t = this.opts.editor.captureSharedEditPositions();
      if (t.body) {
        pos = toWirePosition(t.pos);
        anchor = pos && t.anchor ? toWirePosition(t.anchor) : null;
      }
    } catch { /* 문서를 바꾸는 중 — 다음에 */ }
    const data: PresenceData = { v: 1, name: this.opts.displayName, pos, anchor, n: this.sync.lastOpNumber };
    const key = JSON.stringify(data);
    if (key === this.lastPresenceSent) return;
    this.lastPresenceSent = key;
    this.opts.client.sendPresence(data);
  }

  private receivePresence(clientId: string, raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const o = raw as Record<string, unknown>;
    const data: PresenceData = {
      v: 1,
      name: typeof o.name === 'string' ? o.name.slice(0, 40) : '',
      pos: sanitizeWirePosition(o.pos),
      anchor: sanitizeWirePosition(o.anchor),
      n: typeof o.n === 'number' && Number.isFinite(o.n) ? o.n : 0,
    };
    // 그 사람이 이 위치를 정한 뒤 보낸 op 를 아직 못 받았다 — 받은 뒤 쓴다(안 그러면 그 op 가 위치를 또 민다)
    if ((this.peerOpSeen.get(clientId) ?? 0) < data.n) {
      this.presenceWaiting.set(clientId, data);
      return;
    }
    this.applyPresence(clientId, data);
  }

  private applyPresence(clientId: string, data: PresenceData): void {
    this.presenceWaiting.delete(clientId);
    const name = data.name || this.status.peers.find((p) => p.clientId === clientId)?.name || '참여자';
    this.cursors.setPeer({ clientId, name, pos: data.pos, anchor: data.pos ? data.anchor : null });
    this.repaintCursors();
  }

  private notePeerOp(clientId: string, clientOpId: string | undefined): void {
    if (clientId === this.sync.clientId || !clientOpId) return;
    const n = Number(clientOpId.slice(clientOpId.lastIndexOf(':') + 1));
    if (!Number.isFinite(n)) return;
    if (n > (this.peerOpSeen.get(clientId) ?? 0)) this.peerOpSeen.set(clientId, n);
    const waiting = this.presenceWaiting.get(clientId);
    if (waiting && waiting.n <= n) this.applyPresence(clientId, waiting);
  }

  /** 편집 호출 하나가 실행되기 직전 — 남의 캐럿을 그 편집에 맞춰 옮긴다 */
  private moveRemoteCursors(m: string, args: unknown[]): void {
    this.cursors.forEachPosition((pos) => transformPosition(pos, m, args, this.paraInfo));
  }

  private repaintCursors(): void {
    if (this.disposed) return;
    try { this.cursors.render(); } catch (error) { console.warn('[share] 참여자 캐럿 그리기 실패', error); }
  }

  private emitStatus(): void {
    this.status.pending = this.sync?.pendingCount ?? 0;
    this.opts.onStatus?.(this.currentStatus);
  }
}
