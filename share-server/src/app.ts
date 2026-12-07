// HTTP API + 정적 사이트 + WebSocket 을 묶은 서버.
// Express/Fastify 없이 node:http 로 쓴다 — 경로가 여섯 개뿐이고, 큰 바이트를 흘려보내는
// 스트리밍·업그레이드 처리를 직접 쥐는 편이 더 단순하고 의존성(=공급망 위험)도 적다.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { promises as fsp } from 'node:fs';
import type { Config } from './config.js';
import { HttpError, SHARE_ID_RE, Store, dummyAuth, type DocFormat, type Role, type Share } from './store.js';
import { ProxyTrust, RateLimiter } from './net.js';
import { StaticSite, commonSecurityHeaders } from './static.js';
import { CLOSE, Hub } from './hub.js';

export interface App {
  server: Server;
  store: Store;
  hub: Hub;
  listen(): Promise<number>;
  close(): Promise<void>;
}

const MAGIC_CFB = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]); // HWP 5 (OLE 복합 문서)
const MAGIC_ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // HWPX
const MAGIC_HWP3 = Buffer.from('HWP Document File', 'latin1'); // HWP 3.x

function looksLikeDoc(head: Buffer): boolean {
  return (
    head.subarray(0, 8).equals(MAGIC_CFB) ||
    head.subarray(0, 4).equals(MAGIC_ZIP) ||
    head.subarray(0, MAGIC_HWP3.length).equals(MAGIC_HWP3)
  );
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const s = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(s),
    'Cache-Control': 'no-store',
  });
  res.end(s);
}

function bearer(req: IncomingMessage): string {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  return m ? m[1] : '';
}

function sanitizeFilename(raw: string | undefined): string {
  let name = 'document';
  if (raw) {
    try {
      name = decodeURIComponent(raw);
    } catch {
      name = raw;
    }
  }
  // 경로·제어 문자를 빼고 길이를 자른다.
  name = name.replace(/[\u0000-\u001f\u007f/\\]/g, '_').trim().slice(0, 200);
  return name || 'document';
}

/** 요청 본문을 임시 파일로 받는다(한도 초과면 413). 첫 바이트들을 함께 돌려준다. */
async function receiveBody(req: IncomingMessage, file: string, limit: number): Promise<{ size: number; head: Buffer }> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, 'too-large', { maxBytes: limit });
  const fh = await fsp.open(file, 'w');
  let size = 0;
  const headParts: Buffer[] = [];
  let headLen = 0;
  try {
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > limit) throw new HttpError(413, 'too-large', { maxBytes: limit });
      if (headLen < 32) {
        headParts.push(chunk.subarray(0, 32 - headLen));
        headLen += Math.min(chunk.length, 32 - headLen);
      }
      let off = 0;
      while (off < chunk.length) off += (await fh.write(chunk, off, chunk.length - off)).bytesWritten;
    }
    await fh.sync();
  } catch (e) {
    await fh.close().catch(() => {});
    await fsp.rm(file, { force: true }).catch(() => {});
    throw e;
  }
  await fh.close();
  return { size, head: Buffer.concat(headParts) };
}

export function createApp(cfg: Config): App {
  const store = new Store(cfg.dataDir, cfg.inlineOpMaxBytes);
  const trust = new ProxyTrust(cfg.trustProxy);
  const hub = new Hub(cfg, store, trust);
  const site = new StaticSite(cfg);
  const createLimiter = new RateLimiter(Math.max(1, Math.ceil(cfg.createPerHour / 4)), cfg.createPerHour / 3600);
  const corsAny = cfg.corsOrigins.includes('*');

  function cors(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin;
    if (!origin) return;
    if (corsAny || cfg.corsOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', corsAny ? '*' : origin);
      if (!corsAny) res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Expose-Headers', 'X-Doogle-Seq, X-Doogle-Format, X-Doogle-Filename');
    }
  }

  /** 공유와 역할. 없거나 토큰이 틀리면 똑같이 404. */
  async function authorize(req: IncomingMessage, id: string, allowed: Role[]): Promise<{ share: Share; role: Role }> {
    const token = bearer(req);
    const share = SHARE_ID_RE.test(id) ? await store.get(id) : null;
    if (!share) {
      dummyAuth(token);
      throw new HttpError(404, 'not-found');
    }
    const role = share.authenticate(token);
    if (!role || !allowed.includes(role)) throw new HttpError(404, 'not-found');
    return { share, role };
  }

  function baseUrl(req: IncomingMessage): string {
    return cfg.publicBaseUrl || trust.forwardedOrigin(req);
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    cors(req, res);
    const method = req.method || 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Doogle-Filename, X-Doogle-Format',
        'Access-Control-Max-Age': '600',
      });
      res.end();
      return;
    }
    const p = url.pathname;

    if (p === '/api/health' && method === 'GET') {
      sendJson(res, 200, { ok: true, version: cfg.version });
      return;
    }

    if (p === '/api/shares' && method === 'POST') {
      const ip = trust.clientIp(req);
      if (!createLimiter.take(ip)) throw new HttpError(429, 'rate-limited');
      const fmt = String(req.headers['x-doogle-format'] || '').toLowerCase();
      if (fmt !== 'hwp' && fmt !== 'hwpx') throw new HttpError(400, 'bad-format');
      const filename = sanitizeFilename(req.headers['x-doogle-filename'] as string | undefined);
      if (store.usedBytes >= cfg.maxTotalBytes) throw new HttpError(507, 'storage-full');
      const tmp = store.tmpFile();
      const { size, head } = await receiveBody(req, tmp, cfg.maxDocBytes);
      if (store.usedBytes + size > cfg.maxTotalBytes) {
        await fsp.rm(tmp, { force: true });
        throw new HttpError(507, 'storage-full');
      }
      if (size === 0 || !looksLikeDoc(head)) {
        await fsp.rm(tmp, { force: true });
        throw new HttpError(415, 'not-a-document');
      }
      const { share, tokens } = await store.create({ filename, format: fmt as DocFormat, docTmpPath: tmp });
      const base = baseUrl(req);
      const link = (t: string) => `${base}/s/${share.id}#t=${t}`;
      console.log(`[api] 공유 생성 ${share.id} (${fmt}, ${size} B)`);
      sendJson(res, 201, {
        shareId: share.id,
        editToken: tokens.edit,
        viewToken: tokens.view,
        ownerToken: tokens.owner,
        editUrl: link(tokens.edit),
        viewUrl: link(tokens.view),
      });
      return;
    }

    const m = /^\/api\/shares\/([^/]+)(\/snapshot|\/ops)?$/.exec(p);
    if (!m) throw new HttpError(404, 'not-found');
    const id = m[1];
    const sub = m[2] || '';

    if (sub === '/snapshot' && method === 'GET') {
      const { share } = await authorize(req, id, ['owner', 'edit', 'view']);
      share.touch();
      const snap = await share.openSnapshot();
      try {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': snap.size,
          'X-Doogle-Seq': String(snap.seq),
          'X-Doogle-Format': share.meta.format,
          'X-Doogle-Filename': encodeURIComponent(share.meta.filename),
          'Cache-Control': 'no-store',
        });
        await new Promise<void>((resolve) => {
          const stream = snap.fh.createReadStream({ autoClose: false });
          stream.on('error', () => {
            res.destroy();
            resolve();
          });
          res.on('close', resolve);
          stream.pipe(res);
        });
      } finally {
        await snap.fh.close().catch(() => {});
        snap.release();
      }
      return;
    }

    if (sub === '/snapshot' && method === 'PUT') {
      const { share } = await authorize(req, id, ['owner', 'edit']);
      const seqStr = url.searchParams.get('seq') || '';
      if (!/^\d{1,15}$/.test(seqStr)) throw new HttpError(400, 'bad-seq');
      const seq = Number(seqStr);
      if (seq > share.headSeq) throw new HttpError(409, 'ahead', { headSeq: share.headSeq });
      if (seq <= share.meta.snapshotSeq) {
        // 다른 참가자가 더 새 스냅숏을 이미 올렸다 — 본문은 버리고 성공으로 답한다.
        req.resume();
        sendJson(res, 200, { ok: true, stored: false, snapshotSeq: share.meta.snapshotSeq });
        return;
      }
      const tmp = store.tmpFile();
      const { size, head } = await receiveBody(req, tmp, cfg.maxDocBytes);
      if (size === 0 || !looksLikeDoc(head)) {
        await fsp.rm(tmp, { force: true });
        throw new HttpError(415, 'not-a-document');
      }
      const stored = await share.replaceSnapshot(seq, tmp);
      sendJson(res, 200, { ok: true, stored, snapshotSeq: share.meta.snapshotSeq });
      return;
    }

    if (sub === '/ops' && method === 'GET') {
      const { share } = await authorize(req, id, ['owner', 'edit', 'view']);
      const afterStr = url.searchParams.get('after') || '0';
      if (!/^\d{1,15}$/.test(afterStr)) throw new HttpError(400, 'bad-after');
      const reader = share.iterOps(Number(afterStr));
      share.touch();
      try {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        // 한 덩어리 문자열을 만들지 않고 항목마다 흘려보낸다(연산 하나가 64MB 일 수도 있다).
        let first = true;
        const write = (s: string) =>
          new Promise<void>((resolve) => {
            if (res.write(s)) resolve();
            else res.once('drain', resolve);
          });
        await write('{"ops":[');
        for await (const item of reader.items()) {
          if (res.destroyed) return;
          await write(first ? item : ',' + item);
          first = false;
        }
        res.end(']}');
      } finally {
        reader.close();
      }
      return;
    }

    if (sub === '' && method === 'DELETE') {
      const { share } = await authorize(req, id, ['owner']);
      hub.closeShare(share.id, CLOSE.shareDeleted, 'share deleted');
      await store.delete(share);
      console.log(`[api] 공유 삭제 ${share.id}`);
      sendJson(res, 200, { ok: true });
      return;
    }

    throw new HttpError(404, 'not-found');
  }

  const server = createServer({ requestTimeout: 10 * 60 * 1000, headersTimeout: 30_000 }, (req, res) => {
    commonSecurityHeaders(res, cfg);
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://x');
    } catch {
      res.writeHead(400).end();
      return;
    }
    const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
    const run = isApi ? api(req, res, url) : site.handle(req, res, url.pathname);
    run.catch((e: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (e instanceof HttpError) {
        if (e.status === 413) res.setHeader('Connection', 'close');
        sendJson(res, e.status, { error: e.code, ...e.extra });
        if (e.status === 413) req.destroy();
        return;
      }
      console.error('[http] 처리 실패', e);
      sendJson(res, 500, { error: 'internal' });
    });
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', 'http://x').pathname;
    } catch {
      /* 404 로 */
    }
    hub.handleUpgrade(req, socket, head, pathname);
  });

  let timers: NodeJS.Timeout[] = [];

  return {
    server,
    store,
    hub,
    async listen() {
      await store.init();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(cfg.port, cfg.host, () => resolve());
      });
      const ttlMs = cfg.shareTtlDays * 24 * 60 * 60 * 1000;
      const gc = async () => {
        try {
          const removed = await store.gc(ttlMs, (id) => hub.isBusy(id));
          if (removed.length) console.log(`[gc] 오래된 공유 ${removed.length}개 삭제`);
        } catch (e) {
          console.error('[gc] 실패', e);
        }
      };
      void gc();
      timers = [
        setInterval(gc, cfg.gcIntervalMs),
        setInterval(() => void store.unloadIdle(10 * 60 * 1000), 60 * 1000),
        setInterval(() => createLimiter.sweep(), 10 * 60 * 1000),
      ];
      for (const t of timers) t.unref();
      const addr = server.address();
      return typeof addr === 'object' && addr ? addr.port : cfg.port;
    },
    async close() {
      for (const t of timers) clearInterval(t);
      hub.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      for (const p of store.loadedShares()) {
        const s = await p.catch(() => null);
        await s?.drain();
      }
      await store.closeAll();
    },
  };
}
