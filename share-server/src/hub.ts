// 실시간 방: 공유 하나에 붙은 WebSocket 들.
//
// 흐름: 연결 → 10초 안에 {type:"hello"} → 토큰 확인 → welcome(headSeq) → afterSeq 이후 연산 따라잡기
// → 실시간. 따라잡는 동안 새로 확정된 연산은 소켓별 대기열에 모았다가 따라잡기가 끝나면 이어 보낸다
// — 그래서 모든 소켓이 받는 seq 는 빈틈도 순서 바뀜도 없다.

import { WebSocketServer, WebSocket, type RawData } from 'ws';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Config } from './config.js';
import { HttpError, SHARE_ID_RE, dummyAuth, type CommittedOp, type Role, type Share, type Store } from './store.js';
import { RateLimiter, type ProxyTrust } from './net.js';

const PRE_AUTH_MAX_BYTES = 64 * 1024;
/** 보기 전용 연결은 op 를 보낼 수 없다 — 위치 알림만 받으면 된다 */
const VIEW_MAX_BYTES = 64 * 1024;
const PRESENCE_MAX_BYTES = 32 * 1024;

/** 닫기 코드 */
export const CLOSE = {
  authFailed: 4404,
  authTimeout: 4408,
  resync: 4409,
  shareDeleted: 4410,
  replaced: 4001,
  protocol: 4400,
  tooSlow: 4429,
  serverError: 1011,
  restart: 1012,
} as const;

interface Client {
  ws: WebSocket;
  ip: string;
  shareId: string;
  state: 'pre' | 'catchup' | 'live' | 'closed';
  role?: Role;
  clientId?: string;
  name?: string;
  share?: Share;
  queue: string[];
  alive: boolean;
  chain: Promise<void>;
  presence: RateLimiter;
  ops: RateLimiter;
  authTimer?: NodeJS.Timeout;
}

interface Room {
  share: Share;
  clients: Set<Client>;
}

function setMaxPayload(ws: WebSocket, n: number): void {
  // ws 에는 소켓별 maxPayload 를 바꾸는 공개 API 가 없다 — 인증 전에는 작게 묶어 두려고
  // 수신기 내부 값을 바꾼다. 없으면(라이브러리 변경) 조용히 건너뛴다.
  const r = (ws as unknown as { _receiver?: { _maxPayload?: number } })._receiver;
  if (r && typeof r._maxPayload === 'number') r._maxPayload = n;
}

function str(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;
}

export class Hub {
  readonly wss: WebSocketServer;
  private rooms = new Map<string, Room>();
  private connectLimiter: RateLimiter;
  private heartbeat: NodeJS.Timeout;
  private clients = new Set<Client>();
  /** 재접속 증표(resume)를 만드는 비밀 — 데이터 폴더에 두어 서버를 다시 켜도 같다 */
  private readonly idSecret: Buffer;

  constructor(
    private cfg: Config,
    private store: Store,
    private trust: ProxyTrust,
  ) {
    this.idSecret = loadIdSecret(cfg.dataDir);
    this.wss = new WebSocketServer({
      noServer: true,
      // 한도보다 조금 크게 받아 "너무 큼" 오류를 정중히 돌려준다. 그보다 크면 ws 가 1009 로 끊는다.
      maxPayload: cfg.maxOpBytes + 1024 * 1024,
      perMessageDeflate: false,
      clientTracking: false,
    });
    this.connectLimiter = new RateLimiter(Math.max(1, cfg.wsConnectPerMinute), cfg.wsConnectPerMinute / 60);
    this.heartbeat = setInterval(() => this.beat(), cfg.heartbeatMs);
    this.heartbeat.unref();
    store.onShareBroken = (id) => this.closeShare(id, CLOSE.serverError, 'storage error');
  }

  isBusy(shareId: string): boolean {
    return this.rooms.has(shareId);
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, pathname: string): void {
    const m = /^\/api\/shares\/([^/]+)\/ws$/.exec(pathname);
    if (!m || !SHARE_ID_RE.test(m[1])) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const ip = this.trust.clientIp(req);
    if (!this.connectLimiter.take(ip)) {
      socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nRetry-After: 10\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, m[1], ip));
  }

  private onConnection(ws: WebSocket, shareId: string, ip: string): void {
    const c: Client = {
      ws,
      ip,
      shareId,
      state: 'pre',
      queue: [],
      alive: true,
      chain: Promise.resolve(),
      presence: new RateLimiter(this.cfg.presencePerSecond * 2, this.cfg.presencePerSecond),
      ops: new RateLimiter(this.cfg.opsPerSecond * 4, this.cfg.opsPerSecond),
    };
    this.clients.add(c);
    setMaxPayload(ws, PRE_AUTH_MAX_BYTES);
    c.authTimer = setTimeout(() => {
      if (c.state === 'pre') ws.close(CLOSE.authTimeout, 'auth timeout');
    }, this.cfg.authTimeoutMs);
    ws.on('pong', () => {
      c.alive = true;
    });
    ws.on('message', (data, isBinary) => {
      // 소켓마다 메시지를 하나씩 차례로 처리한다(hello 의 비동기 확인 중에 온 메시지도 순서 유지).
      c.chain = c.chain.then(() => this.onMessage(c, data, isBinary)).catch((e) => {
        console.error('[hub] 메시지 처리 실패', e);
        this.safeClose(c, CLOSE.serverError, 'internal error');
      });
    });
    ws.on('close', () => this.onClose(c));
    ws.on('error', () => {
      /* close 가 뒤따른다 */
    });
  }

  private send(c: Client, msg: string): void {
    if (c.ws.readyState !== WebSocket.OPEN) return;
    if (c.ws.bufferedAmount > this.cfg.maxBufferedBytes) {
      // 받지 못하는 소켓에 계속 쌓으면 서버 메모리가 터진다 — 끊고 다시 붙게 한다.
      c.ws.terminate();
      return;
    }
    c.ws.send(msg);
  }

  private sendJson(c: Client, obj: unknown): void {
    this.send(c, JSON.stringify(obj));
  }

  private safeClose(c: Client, code: number, reason: string): void {
    if (c.ws.readyState === WebSocket.OPEN || c.ws.readyState === WebSocket.CONNECTING) c.ws.close(code, reason);
  }

  private async onMessage(c: Client, data: RawData, isBinary: boolean): Promise<void> {
    if (c.state === 'closed') return;
    if (isBinary) {
      this.sendJson(c, { type: 'error', code: 'binary-not-supported' });
      return;
    }
    const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
    // 크기는 풀기(JSON.parse) 전에 본다 — 보기 전용 연결이 큰 덩이로 메모리를 쓰게 하지 않는다
    if (c.state !== 'pre' && c.role === 'view' && buf.length > VIEW_MAX_BYTES) {
      this.sendJson(c, { type: 'error', code: 'too-large', maxBytes: VIEW_MAX_BYTES });
      return;
    }
    if (c.state !== 'pre' && buf.length > this.cfg.maxOpBytes) {
      this.sendJson(c, { type: 'error', code: 'too-large', maxBytes: this.cfg.maxOpBytes });
      return;
    }
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(buf.toString('utf8'));
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw new Error('not object');
    } catch {
      if (c.state === 'pre') this.safeClose(c, CLOSE.protocol, 'bad json');
      else this.sendJson(c, { type: 'error', code: 'bad-json' });
      return;
    }
    if (c.state === 'pre') {
      if (msg.type !== 'hello') {
        this.safeClose(c, CLOSE.protocol, 'hello expected');
        return;
      }
      await this.onHello(c, msg);
      return;
    }
    switch (msg.type) {
      case 'op':
        this.onOp(c, msg);
        return;
      case 'presence':
        this.onPresence(c, msg);
        return;
      case 'hello':
        this.sendJson(c, { type: 'error', code: 'already-authenticated' });
        return;
      default:
        this.sendJson(c, { type: 'error', code: 'unknown-type' });
    }
  }

  private async onHello(c: Client, msg: Record<string, unknown>): Promise<void> {
    const name = typeof msg.name === 'string' ? msg.name.slice(0, 64) : '';
    const afterSeq = msg.afterSeq === undefined ? 0 : msg.afterSeq;
    if (typeof afterSeq !== 'number' || !Number.isInteger(afterSeq) || afterSeq < 0) {
      this.safeClose(c, CLOSE.protocol, 'bad hello');
      return;
    }
    const share = await this.store.get(c.shareId);
    const role = share ? share.authenticate(msg.token) : (dummyAuth(String(msg.token ?? '')), null);
    if (!share || !role) {
      this.safeClose(c, CLOSE.authFailed, 'not found');
      return;
    }
    if (c.ws.readyState !== WebSocket.OPEN) return;
    clearTimeout(c.authTimer);

    // 따라잡을 수 있는지 먼저 본다 — 압축으로 지워진 구간이면 스냅숏부터 다시 받아야 한다.
    if (afterSeq < share.meta.snapshotSeq || afterSeq > share.headSeq) {
      const code = afterSeq < share.meta.snapshotSeq ? 'pruned' : 'ahead';
      this.sendJson(c, { type: 'error', code, snapshotSeq: share.meta.snapshotSeq, headSeq: share.headSeq });
      this.safeClose(c, CLOSE.resync, code);
      return;
    }

    // clientId 는 서버가 정한다. 다시 붙는 사람은 지난번에 받은 증표(resume)로 같은 id 를 돌려받는다 —
    // 그래야 재전송 op 의 중복을 알아보고, 남의 id 를 흉내 내 남의 op 를 막거나 남을 쫓아낼 수 없다.
    const proposed = str(msg.clientId, 64);
    const resumeIn = str(msg.resume, 128);
    const clientId = proposed && resumeIn && this.checkResume(share.id, proposed, resumeIn)
      ? proposed
      : randomBytes(12).toString('base64url');
    const resume = this.resumeFor(share.id, clientId);

    setMaxPayload(c.ws, role === 'view' ? VIEW_MAX_BYTES : this.cfg.maxOpBytes + 1024 * 1024);
    c.role = role;
    c.clientId = clientId;
    c.name = name;
    c.share = share;

    // 같은 clientId 로 다시 붙으면 옛 소켓을 내보낸다(다른 참가자에게는 peer-leave → peer-join).
    const existing = this.rooms.get(share.id);
    if (existing) {
      for (const other of [...existing.clients]) {
        if (other.clientId === clientId) {
          existing.clients.delete(other);
          this.leave(other, existing);
          other.state = 'closed';
          this.safeClose(other, CLOSE.replaced, 'replaced');
        }
      }
    }
    let room = this.rooms.get(share.id);
    if (!room) {
      room = { share, clients: new Set() };
      this.rooms.set(share.id, room);
      share.onCommit = (ops) => this.broadcastOps(share.id, ops);
    }
    share.attached++;
    share.touch();

    // 여기서부터 await 전까지 동기 — welcome 의 headSeq 와 따라잡기 목록의 끝이 정확히 맞는다.
    const reader = share.iterOps(afterSeq);
    const peers = [...room.clients].map((o) => ({ clientId: o.clientId, name: o.name }));
    c.state = 'catchup';
    room.clients.add(c);
    this.sendJson(c, { type: 'welcome', role, headSeq: share.headSeq, peers, clientId, resume });
    const join = JSON.stringify({ type: 'peer-join', clientId, name });
    for (const o of room.clients) if (o !== c) this.send(o, join);

    try {
      for await (const item of reader.items()) {
        if ((c.state as Client['state']) === 'closed' || c.ws.readyState !== WebSocket.OPEN) return;
        await this.sendAwait(c, `{"type":"op",${item.slice(1)}`);
      }
    } finally {
      reader.close();
    }
    if ((c.state as Client['state']) !== 'catchup') return;
    for (const m of c.queue) this.send(c, m);
    c.queue = [];
    c.state = 'live';
  }

  /** 보내고 소켓에 써질 때까지 기다린다(따라잡기의 역압). */
  private sendAwait(c: Client, msg: string): Promise<void> {
    return new Promise((resolve) => {
      if (c.ws.readyState !== WebSocket.OPEN) return resolve();
      c.ws.send(msg, () => resolve());
    });
  }

  private onOp(c: Client, msg: Record<string, unknown>): void {
    const clientOpId = str(msg.clientOpId, 200);
    if (c.role === 'view') {
      this.sendJson(c, { type: 'error', code: 'readonly', clientOpId: msg.clientOpId ?? null });
      return;
    }
    if (!clientOpId || msg.op === undefined) {
      this.sendJson(c, { type: 'error', code: 'bad-op', clientOpId: msg.clientOpId ?? null });
      return;
    }
    const opJson = JSON.stringify(msg.op);
    if (Buffer.byteLength(opJson, 'utf8') > this.cfg.maxOpBytes) {
      this.sendJson(c, { type: 'error', code: 'too-large', clientOpId, maxBytes: this.cfg.maxOpBytes });
      return;
    }
    const share = c.share!;
    // 낡은 문서를 기준으로 만든 연산은 받지 않는다 — 클라이언트가 그 사이 연산에 맞춰 위치를 고쳐 다시 보낸다.
    // (서버는 연산 내용을 모르므로 위치를 고칠 수 없다. 받아 주면 그 연산이 엉뚱한 자리에 들어간다.)
    // baseSeq 가 없으면 예전 클라이언트 — 종전처럼 받는다.
    const baseSeq = typeof msg.baseSeq === 'number' && Number.isInteger(msg.baseSeq) ? msg.baseSeq : null;
    if (!c.ops.take('op')) {
      this.sendJson(c, { type: 'error', code: 'rate-limited', clientOpId });
      return;
    }
    if (this.store.usedBytes >= this.cfg.maxTotalBytes) {
      this.sendJson(c, { type: 'error', code: 'storage-full', clientOpId });
      return;
    }
    if (baseSeq !== null && baseSeq < share.lastAssignedSeq && !share.hasOp(c.clientId!, clientOpId)) {
      this.sendJson(c, { type: 'reject', clientOpId, headSeq: share.lastAssignedSeq });
      return;
    }
    try {
      // 이미 seq 를 받은 clientOpId(재접속 뒤 재전송)는 null — 무시한다.
      // 원래 메아리는 hello.afterSeq 뒤 따라잡기에 들어 있다.
      const r = share.submitOp(c.clientId!, clientOpId, opJson);
      r?.done.catch(() => {
        this.sendJson(c, { type: 'error', code: 'storage-error', clientOpId });
      });
    } catch (e) {
      const code = e instanceof HttpError ? e.code : 'storage-error';
      this.sendJson(c, { type: 'error', code, clientOpId });
    }
  }

  private resumeFor(shareId: string, clientId: string): string {
    return createHmac('sha256', this.idSecret).update(`${shareId}:${clientId}`).digest('base64url');
  }

  private checkResume(shareId: string, clientId: string, resume: string): boolean {
    const want = Buffer.from(this.resumeFor(shareId, clientId));
    const got = Buffer.from(resume);
    return want.length === got.length && timingSafeEqual(want, got);
  }

  private onPresence(c: Client, msg: Record<string, unknown>): void {
    if (!c.presence.take(c.clientId!)) return; // 넘치면 조용히 버린다(다음 것이 곧 온다)
    const out = JSON.stringify({ type: 'presence', clientId: c.clientId, data: msg.data ?? null });
    if (out.length > PRESENCE_MAX_BYTES) {
      this.sendJson(c, { type: 'error', code: 'presence-too-large' });
      return;
    }
    const room = this.rooms.get(c.shareId);
    if (!room) return;
    for (const o of room.clients) if (o !== c && o.state !== 'closed') this.send(o, out);
  }

  private broadcastOps(shareId: string, ops: CommittedOp[]): void {
    const room = this.rooms.get(shareId);
    if (!room) return;
    for (const o of room.clients) {
      for (const op of ops) {
        if (o.state === 'live') this.send(o, op.wsMessage);
        else if (o.state === 'catchup') o.queue.push(op.wsMessage);
      }
    }
  }

  private leave(c: Client, room: Room): void {
    if (!c.share) return;
    c.share.attached = Math.max(0, c.share.attached - 1);
    c.share.touch();
    const msg = JSON.stringify({ type: 'peer-leave', clientId: c.clientId, name: c.name });
    for (const o of room.clients) if (o !== c) this.send(o, msg);
    if (room.clients.size === 0) {
      this.rooms.delete(c.shareId);
      if (room.share.onCommit) room.share.onCommit = null;
    }
  }

  private onClose(c: Client): void {
    clearTimeout(c.authTimer);
    this.clients.delete(c);
    const wasActive = c.state === 'catchup' || c.state === 'live';
    c.state = 'closed';
    c.queue = [];
    if (!wasActive) return;
    const room = this.rooms.get(c.shareId);
    if (!room || !room.clients.has(c)) return;
    room.clients.delete(c);
    this.leave(c, room);
  }

  /** 공유의 모든 소켓을 닫는다(삭제 4410, 고장 1011). */
  closeShare(shareId: string, code: number, reason: string): void {
    for (const c of this.clients) {
      if (c.shareId === shareId) {
        c.state = 'closed';
        this.safeClose(c, code, reason);
      }
    }
    const room = this.rooms.get(shareId);
    if (room) {
      room.share.attached = 0;
      room.share.onCommit = null;
      this.rooms.delete(shareId);
    }
  }

  private beat(): void {
    for (const c of this.clients) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      try {
        c.ws.ping();
      } catch {
        /* 무시 */
      }
    }
    this.connectLimiter.sweep();
  }

  close(code: number = CLOSE.restart): void {
    clearInterval(this.heartbeat);
    for (const c of this.clients) this.safeClose(c, code, 'server shutdown');
    this.wss.close();
  }
}

/** 데이터 폴더의 비밀을 읽거나 새로 만든다(0600) */
function loadIdSecret(dataDir: string): Buffer {
  const file = path.join(dataDir, 'client-id.secret');
  try {
    const b = fs.readFileSync(file);
    if (b.length >= 32) return b;
  } catch { /* 새로 만든다 */ }
  const b = randomBytes(32);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, b, { mode: 0o600 });
  return b;
}
