/**
 * [doogle 공유] 공유 서버와 말하는 부분 — HTTP(만들기·스냅샷·끝내기) + WebSocket(편집 흐름).
 * 서버 계약은 share-server/README.md 와 같다. 토큰은 URL 이 아니라 머리글·첫 메시지로만 보낸다.
 */

import type { ShareOp } from './op-codec.ts';
import type { ServerOp } from './share-sync.ts';

export type ShareRole = 'edit' | 'view' | 'owner';
export type DocFormat = 'hwp' | 'hwpx';

export interface CreatedShare {
  shareId: string;
  editToken: string;
  viewToken: string;
  ownerToken: string;
  editUrl: string;
  viewUrl: string;
}

export interface ShareSnapshot {
  bytes: Uint8Array;
  seq: number;
  format: DocFormat;
  fileName: string;
}

export interface Peer { clientId: string; name: string }

export interface ConnectionHandlers {
  /** clientId·resume 은 서버가 정한다 — 다시 붙을 때 resume 을 내면 같은 clientId 를 돌려받는다 */
  onWelcome(info: { role: ShareRole; headSeq: number; peers: Peer[]; clientId: string; resume: string }): void;
  onOp(op: ServerOp): void;
  /** 내 op 가 낡은 문서 기준이라 거절됐다 — 고쳐서 다시 보낸다 */
  onReject?(clientOpId: string, headSeq: number): void;
  onPresence?(clientId: string, data: unknown): void;
  onPeerJoin?(peer: Peer): void;
  onPeerLeave?(peer: Peer): void;
  onStatus?(status: 'connecting' | 'online' | 'offline' | 'ended'): void;
  onError?(code: string, message?: string): void;
  /** 내 op 하나를 서버가 받지 않았다(too-large·bad-op·readonly·storage-error) */
  onOpError?(clientOpId: string, code: string): void;
  /**
   * 서버가 내 문서가 너무 낡았거나(압축으로 지난 op 를 버림) 서버보다 앞섰다고 한다(4409).
   * 스냅샷을 새로 받아 다시 맞춘 뒤에 다시 붙는다 — 끝날 때까지 기다린다.
   */
  onOutOfDate?(): Promise<void>;
}

function trimBase(url: string): string { return url.replace(/\/+$/, ''); }

async function ensureOk(res: Response): Promise<Response> {
  if (res.ok) return res;
  if (res.status === 404) throw new Error('공유를 찾을 수 없습니다. 링크가 틀렸거나 공유가 끝났습니다.');
  let detail = '';
  try { detail = (await res.text()).slice(0, 200); } catch { /* 본문 없음 */ }
  throw new Error(`공유 서버 오류 (${res.status})${detail ? `: ${detail}` : ''}`);
}

export async function createShare(baseUrl: string, bytes: Uint8Array, fileName: string, format: DocFormat): Promise<CreatedShare> {
  const res = await fetch(`${trimBase(baseUrl)}/api/shares`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Doogle-Filename': encodeURIComponent(fileName),
      'X-Doogle-Format': format,
    },
    body: bytes as BodyInit,
  });
  return (await ensureOk(res)).json() as Promise<CreatedShare>;
}

/** 공유 링크(`…/s/<id>#t=<token>`)에서 서버 주소·공유 id·토큰을 꺼낸다 */
export function parseShareLink(link: string): { baseUrl: string; shareId: string; token: string } | null {
  let url: URL;
  try { url = new URL(link); } catch { return null; }
  const m = /^(.*)\/s\/([A-Za-z0-9_-]{8,})\/?$/.exec(url.pathname);
  const token = new URLSearchParams(url.hash.replace(/^#/, '')).get('t');
  if (!m || !token) return null;
  return { baseUrl: `${url.origin}${m[1]}`, shareId: m[2], token };
}

export class ShareClient {
  readonly baseUrl: string;
  readonly shareId: string;
  private readonly token: string;
  private ws: WebSocket | null = null;
  private closed = false;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(baseUrl: string, shareId: string, token: string) {
    this.baseUrl = trimBase(baseUrl);
    this.shareId = shareId;
    this.token = token;
  }

  private url(path: string): string {
    return `${this.baseUrl}/api/shares/${encodeURIComponent(this.shareId)}${path}`;
  }

  private auth(): Record<string, string> { return { Authorization: `Bearer ${this.token}` }; }

  async fetchSnapshot(): Promise<ShareSnapshot> {
    const res = await ensureOk(await fetch(this.url('/snapshot'), { headers: this.auth() }));
    const format = res.headers.get('X-Doogle-Format') === 'hwpx' ? 'hwpx' : 'hwp';
    const rawName = res.headers.get('X-Doogle-Filename') ?? '';
    let fileName = 'shared.hwp';
    try { fileName = decodeURIComponent(rawName) || fileName; } catch { /* 그대로 */ }
    return {
      bytes: new Uint8Array(await res.arrayBuffer()),
      seq: Number(res.headers.get('X-Doogle-Seq') ?? 0) || 0,
      format,
      fileName,
    };
  }

  async putSnapshot(seq: number, bytes: Uint8Array): Promise<void> {
    await ensureOk(await fetch(this.url(`/snapshot?seq=${seq}`), {
      method: 'PUT',
      headers: { ...this.auth(), 'Content-Type': 'application/octet-stream' },
      body: bytes as BodyInit,
    }));
  }

  async endShare(): Promise<void> {
    await ensureOk(await fetch(this.url(''), { method: 'DELETE', headers: this.auth() }));
  }

  /** 편집 흐름에 붙는다. 끊기면 점점 늘어나는 간격으로 다시 붙는다(afterSeq 는 그때그때 물어본다). */
  connect(hello: { identity: () => { clientId: string; resume: string }; name: string; afterSeq: () => number }, h: ConnectionHandlers): void {
    if (this.closed) return;
    h.onStatus?.('connecting');
    const wsUrl = this.url('/ws').replace(/^http/, 'ws');
    const ws = new WebSocket(wsUrl);
    this.ws = ws;
    ws.onopen = () => {
      const id = hello.identity();
      ws.send(JSON.stringify({ type: 'hello', token: this.token, clientId: id.clientId, resume: id.resume, name: hello.name, afterSeq: hello.afterSeq() }));
    };
    ws.onmessage = (ev) => {
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      switch (msg.type) {
        case 'welcome':
          this.retry = 0;
          h.onStatus?.('online');
          h.onWelcome({
            role: msg.role as ShareRole,
            headSeq: Number(msg.headSeq) || 0,
            peers: Array.isArray(msg.peers) ? (msg.peers as Peer[]).map((p) => ({ clientId: String(p?.clientId ?? ''), name: String(p?.name ?? '') })) : [],
            clientId: String(msg.clientId ?? ''),
            resume: String(msg.resume ?? ''),
          });
          break;
        case 'op':
          h.onOp({ seq: Number(msg.seq), clientId: String(msg.clientId), clientOpId: msg.clientOpId as string | undefined, op: msg.op as ShareOp });
          break;
        case 'reject':
          h.onReject?.(String(msg.clientOpId), Number(msg.headSeq) || 0);
          break;
        case 'presence':
          h.onPresence?.(String(msg.clientId), msg.data);
          break;
        case 'peer-join':
          h.onPeerJoin?.({ clientId: String(msg.clientId), name: String(msg.name ?? '') });
          break;
        case 'peer-leave':
          h.onPeerLeave?.({ clientId: String(msg.clientId), name: String(msg.name ?? '') });
          break;
        case 'error':
          if (typeof msg.clientOpId === 'string' && msg.clientOpId) h.onOpError?.(msg.clientOpId, String(msg.code ?? 'error'));
          h.onError?.(String(msg.code ?? 'error'), msg.message as string | undefined);
          break;
      }
    };
    ws.onclose = (ev) => {
      if (this.ws === ws) this.ws = null;
      if (ev.code === 4410) { this.closed = true; h.onStatus?.('ended'); return; }
      if (ev.code === 4404) { this.closed = true; h.onError?.('not-found', '공유를 찾을 수 없습니다.'); h.onStatus?.('ended'); return; }
      if (this.closed) return;
      h.onStatus?.('offline');
      if (ev.code === 4409 && h.onOutOfDate) {
        // 같은 afterSeq 로 다시 붙으면 또 4409 다 — 먼저 서버 문서로 다시 맞춘다
        void h.onOutOfDate().catch(() => {}).then(() => {
          if (this.closed) return;
          const delay = Math.min(30_000, 500 * 2 ** this.retry++);
          this.retryTimer = setTimeout(() => this.connect(hello, h), delay);
        });
        return;
      }
      const delay = Math.min(30_000, 500 * 2 ** this.retry++) * (0.75 + Math.random() * 0.5);
      this.retryTimer = setTimeout(() => this.connect(hello, h), delay);
    };
  }

  /** 지금 연결을 끊고 곧바로 다시 붙는다(서버 문서로 다시 맞춘 뒤 처음부터 따라잡기) */
  restart(): void {
    if (this.closed) return;
    this.retry = 0;
    const ws = this.ws;
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close(4000, 'resync');
  }

  get online(): boolean { return this.ws?.readyState === WebSocket.OPEN; }

  sendOp(msg: { clientOpId: string; baseSeq: number; op: ShareOp }): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type: 'op', ...msg }));
    return true;
  }

  sendPresence(data: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'presence', data }));
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.ws?.close(1000);
    this.ws = null;
  }
}
