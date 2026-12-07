// 공유 문서 저장소.
//
// 디스크 배치(공유 하나당 디렉터리 하나):
//   <DATA_DIR>/shares/<shareId>/
//     meta.json              — 이름·형식·토큰 해시·현재 스냅숏/로그 세대
//     snapshot-<seq>.bin     — seq 까지의 연산이 반영된 문서 바이트
//     ops-<gen>.jsonl        — seq 순서의 연산 로그(한 줄 = 한 연산, 추가만 한다)
//     blobs/<seq>.json       — inlineOpMaxBytes 보다 큰 연산의 본문(JSONL 줄에는 "opBlob":true)
//
// 서버는 연산 내용을 해석하지 않는다. 받은 op 를 JSON 그대로 적고 그대로 돌려준다.
// 로그 줄 형식은 GET /ops 의 항목 형식과 같다: {"seq":N,"clientId":"..","clientOpId":"..","op":<원본>}
// — 덕분에 읽을 때 다시 직렬화하지 않고 바이트를 그대로 흘려보낼 수 있다.
//
// 동시성: 공유마다 직렬 큐(chain) 하나로 로그 쓰기·스냅숏 교체·압축·삭제를 줄 세운다.
// seq 는 받는 순간 동기적으로 매기고(head+1), 쓰기는 모아서(group commit) 한 번의
// write + fdatasync 로 끝낸 뒤에야 방송한다 — 방송된 연산은 항상 디스크에 있다.

import * as fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import * as path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type Role = 'owner' | 'edit' | 'view';
export type DocFormat = 'hwp' | 'hwpx';

export interface ShareMeta {
  v: 1;
  id: string;
  createdAt: number;
  lastActiveAt: number;
  filename: string;
  format: DocFormat;
  tokenHashes: { owner: string; edit: string; view: string };
  snapshotSeq: number;
  snapshotFile: string;
  logGen: number;
}

interface IndexEntry {
  seq: number;
  /** 로그 파일 안의 줄 시작 위치와 길이(줄바꿈 제외). */
  offset: number;
  length: number;
  blob: boolean;
  /** `{"seq":N,"clientId":..,"clientOpId":..` — 닫는 괄호 없는 머리. 블롭 항목을 다시 짤 때 쓴다. */
  prefix: string;
  clientOpId: string;
  clientId: string;
}

interface PendingOp {
  seq: number;
  clientId: string;
  clientOpId: string;
  opJson: string;
  resolve: () => void;
  reject: (e: Error) => void;
}

/** 확정(디스크에 기록)된 연산. 방송용 문자열을 미리 만들어 둔다. */
export interface CommittedOp {
  seq: number;
  clientId: string;
  clientOpId: string;
  /** `{"type":"op","seq":..,"clientId":..,"clientOpId":..,"op":..}` */
  wsMessage: string;
}

function opKey(clientId: string, clientOpId: string): string { return `${clientId}\u0000${clientOpId}`; }

/** 폴더 안 파일 크기 합(없으면 0) */
async function dirBytes(dir: string): Promise<number> {
  let total = 0;
  let entries: fs.Dirent[];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirBytes(p);
    else if (e.isFile()) total += await fsp.stat(p).then((st) => st.size, () => 0);
  }
  return total;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export const SHARE_ID_RE = /^[A-Za-z0-9_-]{22}$/;

export function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest();
}

const DUMMY_HASH = sha256('doogle-dummy');

/** 토큰 비교 흉내 — 없는 공유에도 같은 일을 해서 존재 여부가 시간으로 새지 않게 한다. */
export function dummyAuth(token: string): void {
  const h = sha256(token);
  timingSafeEqual(h, DUMMY_HASH);
  timingSafeEqual(h, DUMMY_HASH);
  timingSafeEqual(h, DUMMY_HASH);
}

async function fsyncDir(dir: string): Promise<void> {
  // Windows 에서는 디렉터리를 열 수 없다 — 무시해도 NTFS 는 메타데이터를 저널링한다.
  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(dir, 'r');
    await fh.sync();
  } catch {
    /* 무시 */
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** 임시 파일에 쓰고 fsync 한 뒤 이름을 바꾼다. */
export async function writeFileAtomic(file: string, data: string | Buffer): Promise<void> {
  const tmp = `${file}.tmp-${randomBytes(6).toString('hex')}`;
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, file);
  await fsyncDir(path.dirname(file));
}

async function writeAll(fh: fsp.FileHandle, buf: Buffer, position: number | null): Promise<void> {
  let off = 0;
  while (off < buf.length) {
    const { bytesWritten } = await fh.write(buf, off, buf.length - off, position === null ? null : position + off);
    off += bytesWritten;
  }
}

async function readRange(fh: fsp.FileHandle, offset: number, length: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await fh.read(buf, got, length - got, offset + got);
    if (bytesRead === 0) throw new Error('로그 파일이 예상보다 짧다');
    got += bytesRead;
  }
  return buf;
}

function mkPrefix(seq: number, clientId: string, clientOpId: string): string {
  return JSON.stringify({ seq, clientId, clientOpId }).slice(0, -1);
}

/** 연산 하나를 읽어 오는 목록. iterOps 가 만든다. close() 를 꼭 불러야 지연 삭제가 진행된다. */
export interface OpReader {
  count: number;
  /** 항목 JSON 문자열을 차례로 낸다: {"seq":..,"clientId":..,"clientOpId":..,"op":..} */
  items(): AsyncGenerator<string>;
  close(): void;
}

export class Share {
  readonly dir: string;
  meta: ShareMeta;
  /** 디스크에 확정된 마지막 seq. */
  headSeq: number;
  /** 매긴 마지막 seq(확정 전 포함). */
  private assignedSeq: number;
  private index: IndexEntry[];
  /** 이미 seq 를 받은 clientOpId — 재접속 뒤 다시 보낸 연산을 걸러 낸다. */
  private seenOpIds: Set<string>;
  private logFh: fsp.FileHandle;
  private logSize: number;
  private chain: Promise<unknown> = Promise.resolve();
  private pending: PendingOp[] = [];
  private flushQueued = false;
  private readers = 0;
  private pendingDeletes: string[] = [];
  deleted = false;
  broken = false;
  /** 붙어 있는 WebSocket 수(허브가 관리). 0 이고 오래 쉬면 메모리에서 내린다. */
  attached = 0;
  lastUsed = Date.now();
  onCommit: ((ops: CommittedOp[]) => void) | null = null;
  onBroken: ((err: Error) => void) | null = null;

  private constructor(
    dir: string,
    meta: ShareMeta,
    logFh: fsp.FileHandle,
    logSize: number,
    index: IndexEntry[],
    readonly inlineOpMaxBytes: number,
  ) {
    this.dir = dir;
    this.meta = meta;
    this.logFh = logFh;
    this.logSize = logSize;
    this.index = index;
    this.headSeq = index.length ? index[index.length - 1].seq : meta.snapshotSeq;
    this.assignedSeq = this.headSeq;
    this.seenOpIds = new Set(index.map((e) => opKey(e.clientId, e.clientOpId)));
  }

  get id(): string {
    return this.meta.id;
  }

  private logPath(gen = this.meta.logGen): string {
    return path.join(this.dir, `ops-${gen}.jsonl`);
  }

  private blobPath(seq: number): string {
    return path.join(this.dir, 'blobs', `${seq}.json`);
  }

  snapshotPath(): string {
    return path.join(this.dir, this.meta.snapshotFile);
  }

  /** 직렬 큐에 일을 넣는다. 앞 일이 실패해도 다음 일은 돈다. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => {});
    return p;
  }

  /** 토큰 → 역할. 세 해시를 모두 같은 시간에 비교한다. */
  authenticate(token: unknown): Role | null {
    if (typeof token !== 'string' || token.length === 0 || token.length > 256) {
      dummyAuth('');
      return null;
    }
    const h = sha256(token);
    const th = this.meta.tokenHashes;
    const owner = timingSafeEqual(h, Buffer.from(th.owner, 'hex'));
    const edit = timingSafeEqual(h, Buffer.from(th.edit, 'hex'));
    const view = timingSafeEqual(h, Buffer.from(th.view, 'hex'));
    return owner ? 'owner' : edit ? 'edit' : view ? 'view' : null;
  }

  // ── 생성·적재 ─────────────────────────────────────────────

  static async create(
    sharesDir: string,
    init: { filename: string; format: DocFormat; docTmpPath: string },
    inlineOpMaxBytes: number,
  ): Promise<{ share: Share; tokens: { owner: string; edit: string; view: string } }> {
    const id = randomToken(16);
    const dir = path.join(sharesDir, id);
    await fsp.mkdir(path.join(dir, 'blobs'), { recursive: true });
    const tokens = { owner: randomToken(32), edit: randomToken(32), view: randomToken(32) };
    const now = Date.now();
    const meta: ShareMeta = {
      v: 1,
      id,
      createdAt: now,
      lastActiveAt: now,
      filename: init.filename,
      format: init.format,
      tokenHashes: {
        owner: sha256(tokens.owner).toString('hex'),
        edit: sha256(tokens.edit).toString('hex'),
        view: sha256(tokens.view).toString('hex'),
      },
      snapshotSeq: 0,
      snapshotFile: 'snapshot-0.bin',
      logGen: 0,
    };
    await fsp.rename(init.docTmpPath, path.join(dir, meta.snapshotFile));
    const logFh = await fsp.open(path.join(dir, 'ops-0.jsonl'), 'a');
    await logFh.sync();
    // meta.json 이 마지막 — 이것이 있어야 공유로 인정된다.
    await writeFileAtomic(path.join(dir, 'meta.json'), JSON.stringify(meta));
    await fsyncDir(sharesDir);
    return { share: new Share(dir, meta, logFh, 0, [], inlineOpMaxBytes), tokens };
  }

  static async readMeta(dir: string): Promise<ShareMeta | null> {
    try {
      const meta = JSON.parse(await fsp.readFile(path.join(dir, 'meta.json'), 'utf8')) as ShareMeta;
      if (meta.v !== 1 || !SHARE_ID_RE.test(meta.id)) return null;
      return meta;
    } catch {
      return null;
    }
  }

  static async load(dir: string, inlineOpMaxBytes: number): Promise<Share | null> {
    const meta = await Share.readMeta(dir);
    if (!meta) return null;
    const logPath = path.join(dir, `ops-${meta.logGen}.jsonl`);
    const fh = await fsp.open(logPath, fs.existsSync(logPath) ? 'r+' : 'w+');
    const index: IndexEntry[] = [];
    let validEnd = 0;
    try {
      // 줄 단위로 훑으며 색인을 만든다. 마지막 줄이 깨졌으면(쓰다가 꺼짐) 그 앞에서 자른다.
      const size = (await fh.stat()).size;
      const CHUNK = 4 * 1024 * 1024;
      let carry: Buffer = Buffer.alloc(0);
      let carryStart = 0;
      let pos = 0;
      let expected = -1;
      let stop = false;
      while (pos < size && !stop) {
        const n = Math.min(CHUNK, size - pos);
        const chunk = await readRange(fh, pos, n);
        pos += n;
        const buf: Buffer = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        let start = 0;
        for (;;) {
          const nl = buf.indexOf(0x0a, start);
          if (nl < 0) break;
          const lineOffset = carryStart + start;
          const line = buf.subarray(start, nl);
          start = nl + 1;
          let rec: { seq?: unknown; clientId?: unknown; clientOpId?: unknown; opBlob?: unknown; op?: unknown };
          try {
            rec = JSON.parse(line.toString('utf8'));
          } catch {
            stop = true;
            break;
          }
          const seq = rec.seq;
          if (typeof seq !== 'number' || typeof rec.clientId !== 'string' || typeof rec.clientOpId !== 'string') {
            stop = true;
            break;
          }
          if (expected >= 0 && seq !== expected) {
            stop = true;
            break;
          }
          if (rec.opBlob === true && !fs.existsSync(path.join(dir, 'blobs', `${seq}.json`))) {
            stop = true;
            break;
          }
          expected = seq + 1;
          validEnd = lineOffset + line.length + 1;
          if (seq <= meta.snapshotSeq) continue; // 압축 전 남은 줄
          if (index.length === 0 && seq !== meta.snapshotSeq + 1) {
            stop = true;
            validEnd = lineOffset;
            break;
          }
          index.push({
            seq,
            offset: lineOffset,
            length: line.length,
            blob: rec.opBlob === true,
            prefix: mkPrefix(seq, rec.clientId, rec.clientOpId),
            clientOpId: rec.clientOpId,
            clientId: String(rec.clientId),
          });
        }
        carry = buf.subarray(start);
        carryStart += start;
      }
      if (validEnd < size) {
        console.warn(`[store] ${meta.id}: 로그 끝 ${size - validEnd} 바이트가 깨져 잘라 낸다`);
        await fh.truncate(validEnd);
        await fh.sync();
      }
    } finally {
      await fh.close();
    }
    const logFh = await fsp.open(logPath, 'a');
    const share = new Share(dir, meta, logFh, validEnd, index, inlineOpMaxBytes);
    await share.cleanupOrphans();
    return share;
  }

  /** 현재 세대가 아닌 로그·스냅숏, 확정되지 않은 블롭, 임시 파일을 지운다. */
  private async cleanupOrphans(): Promise<void> {
    const keep = new Set(['meta.json', 'blobs', this.meta.snapshotFile, `ops-${this.meta.logGen}.jsonl`]);
    for (const name of await fsp.readdir(this.dir)) {
      if (!keep.has(name)) await fsp.rm(path.join(this.dir, name), { force: true, recursive: true }).catch(() => {});
    }
    const blobDir = path.join(this.dir, 'blobs');
    await fsp.mkdir(blobDir, { recursive: true });
    const live = new Set(this.index.filter((e) => e.blob).map((e) => `${e.seq}.json`));
    for (const name of await fsp.readdir(blobDir)) {
      if (!live.has(name)) await fsp.rm(path.join(blobDir, name), { force: true }).catch(() => {});
    }
  }

  // ── 연산 기록 ─────────────────────────────────────────────

  /**
   * 연산을 받아 seq 를 매긴다. 이미 본 clientOpId 면 null(무시).
   * 반환된 promise 는 디스크 확정 후 풀린다 — 방송은 onCommit 이 한다.
   */
  /** 지금까지 매긴 마지막 seq(디스크 확정·방송 전 것 포함) */
  get lastAssignedSeq(): number { return this.assignedSeq; }

  /** 이 clientOpId 가 이미 seq 를 받았는가 */
  hasOp(clientId: string, clientOpId: string): boolean { return this.seenOpIds.has(opKey(clientId, clientOpId)); }

  /** op 가 디스크에 늘 때마다(바이트) — 저장소가 전체 사용량을 센다 */
  onGrow: ((bytes: number) => void) | null = null;

  submitOp(clientId: string, clientOpId: string, opJson: string): { seq: number; done: Promise<void> } | null {
    if (this.deleted) throw new HttpError(404, 'not-found');
    if (this.broken) throw new HttpError(503, 'storage-error');
    // 같은 사람(서버가 정한 clientId)의 같은 clientOpId 만 중복이다 — 남의 id 를 흉내 내 남의 op 를 막을 수 없다
    const key = opKey(clientId, clientOpId);
    if (this.seenOpIds.has(key)) return null;
    this.seenOpIds.add(key);
    this.onGrow?.(opJson.length + 64);
    const seq = ++this.assignedSeq;
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const done = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    done.catch(() => {}); // 호출자가 안 기다려도 처리되지 않은 거부가 되지 않게
    this.pending.push({ seq, clientId, clientOpId, opJson, resolve, reject });
    if (!this.flushQueued) {
      this.flushQueued = true;
      void this.serial(() => this.flush());
    }
    this.lastUsed = Date.now();
    return { seq, done };
  }

  private async flush(): Promise<void> {
    this.flushQueued = false;
    const batch = this.pending;
    this.pending = [];
    if (batch.length === 0) return;
    if (this.deleted || this.broken) {
      for (const p of batch) p.reject(new Error('share unavailable'));
      return;
    }
    try {
      const lines: Buffer[] = [];
      const entries: IndexEntry[] = [];
      const committed: CommittedOp[] = [];
      let off = this.logSize;
      let wroteBlob = false;
      for (const p of batch) {
        const prefix = mkPrefix(p.seq, p.clientId, p.clientOpId);
        let line: string;
        let blob = false;
        if (Buffer.byteLength(p.opJson, 'utf8') > this.inlineOpMaxBytes) {
          await writeFileAtomic(this.blobPath(p.seq), p.opJson);
          wroteBlob = true;
          blob = true;
          line = `${prefix},"opBlob":true}`;
        } else {
          line = `${prefix},"op":${p.opJson}}`;
        }
        const buf = Buffer.from(line + '\n', 'utf8');
        lines.push(buf);
        entries.push({ seq: p.seq, offset: off, length: buf.length - 1, blob, prefix, clientOpId: p.clientOpId, clientId: p.clientId });
        off += buf.length;
        committed.push({
          seq: p.seq,
          clientId: p.clientId,
          clientOpId: p.clientOpId,
          wsMessage: `{"type":"op",${prefix.slice(1)},"op":${p.opJson}}`,
        });
      }
      if (wroteBlob) await fsyncDir(path.join(this.dir, 'blobs'));
      await writeAll(this.logFh, lines.length === 1 ? lines[0] : Buffer.concat(lines), null);
      await this.logFh.datasync();
      this.logSize = off;
      for (const e of entries) this.index.push(e);
      this.headSeq = batch[batch.length - 1].seq;
      for (const p of batch) p.resolve();
      try {
        this.onCommit?.(committed);
      } catch (e) {
        console.error('[store] onCommit 실패', e);
      }
      await this.touchMaybe();
    } catch (err) {
      // 로그가 어디까지 적혔는지 알 수 없다 — 이 공유를 고장 상태로 두고 메모리에서 내린다.
      // 다음 접근 때 디스크에서 다시 읽으면(깨진 꼬리는 잘라 냄) 일관된 상태로 돌아온다.
      this.broken = true;
      const e = err instanceof Error ? err : new Error(String(err));
      for (const p of batch) p.reject(e);
      console.error(`[store] ${this.id}: 로그 쓰기 실패`, e);
      this.onBroken?.(e);
    }
  }

  // ── 연산 읽기 ─────────────────────────────────────────────

  /** seq > after 인 확정 연산을 읽는 목록. 압축으로 이미 지워졌으면 410. */
  iterOps(after: number): OpReader {
    if (this.deleted) throw new HttpError(404, 'not-found');
    if (after < this.meta.snapshotSeq) {
      throw new HttpError(410, 'pruned', { snapshotSeq: this.meta.snapshotSeq });
    }
    if (after > this.headSeq) throw new HttpError(409, 'ahead', { headSeq: this.headSeq });
    // seq 가 빈틈없이 이어지므로 위치를 바로 계산한다.
    const first = this.index.length ? this.index[0].seq : this.headSeq + 1;
    const entries = this.index.slice(Math.max(0, after + 1 - first));
    const logPath = this.logPath();
    const blobPath = (seq: number) => this.blobPath(seq);
    this.readers++;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      this.readers--;
      void this.runPendingDeletes();
    };
    return {
      count: entries.length,
      close,
      async *items() {
        if (entries.length === 0) return;
        const fh = await fsp.open(logPath, 'r');
        try {
          for (const e of entries) {
            if (e.blob) {
              const body = await fsp.readFile(blobPath(e.seq), 'utf8');
              yield `${e.prefix},"op":${body}}`;
            } else {
              yield (await readRange(fh, e.offset, e.length)).toString('utf8');
            }
          }
        } finally {
          await fh.close();
        }
      },
    };
  }

  // ── 스냅숏 교체와 압축 ────────────────────────────────────

  /**
   * 업로드된 스냅숏(tmpPath)을 seq 로 들인다. seq 가 현재 스냅숏 이하면 버리고 false.
   * seq 가 확정 head 보다 크면 409. 들인 뒤 seq 이하 연산을 새 로그 세대로 옮겨 지운다.
   */
  replaceSnapshot(seq: number, tmpPath: string): Promise<boolean> {
    return this.serial(async () => {
      try {
        if (this.deleted || this.broken) throw new HttpError(404, 'not-found');
        if (seq > this.headSeq) throw new HttpError(409, 'ahead', { headSeq: this.headSeq });
        if (seq <= this.meta.snapshotSeq) return false;
        const snapName = `snapshot-${seq}.bin`;
        await fsp.rename(tmpPath, path.join(this.dir, snapName));
        tmpPath = '';

        // 새 로그 세대: seq 보다 큰 줄만 옮긴다.
        const keep = this.index.filter((e) => e.seq > seq);
        const dropped = this.index.filter((e) => e.seq <= seq);
        const newGen = this.meta.logGen + 1;
        const newPath = this.logPath(newGen);
        const oldPath = this.logPath();
        const src = await fsp.open(oldPath, 'r');
        const dst = await fsp.open(newPath, 'w');
        const newIndex: IndexEntry[] = [];
        let off = 0;
        try {
          for (const e of keep) {
            const buf = await readRange(src, e.offset, e.length + 1);
            await writeAll(dst, buf, off);
            newIndex.push({ ...e, offset: off });
            off += buf.length;
          }
          await dst.sync();
        } finally {
          await src.close();
          await dst.close();
        }
        const oldSnap = this.snapshotPath();
        const newMeta: ShareMeta = {
          ...this.meta,
          snapshotSeq: seq,
          snapshotFile: snapName,
          logGen: newGen,
          lastActiveAt: Date.now(),
        };
        await writeFileAtomic(path.join(this.dir, 'meta.json'), JSON.stringify(newMeta));
        // 여기부터 새 상태. 옛 파일은 읽는 사람이 없을 때 지운다.
        this.meta = newMeta;
        await this.logFh.close();
        this.logFh = await fsp.open(newPath, 'a');
        this.logSize = off;
        this.index = newIndex;
        this.pendingDeletes.push(oldPath, oldSnap, ...dropped.filter((e) => e.blob).map((e) => this.blobPath(e.seq)));
        await this.runPendingDeletes();
        return true;
      } finally {
        if (tmpPath) await fsp.rm(tmpPath, { force: true }).catch(() => {});
      }
    });
  }

  /** 스냅숏 파일을 연다 — 연 뒤에는 교체돼도 같은 내용을 끝까지 읽는다. */
  async openSnapshot(): Promise<{ fh: fsp.FileHandle; size: number; seq: number; release: () => void }> {
    if (this.deleted) throw new HttpError(404, 'not-found');
    this.readers++;
    const seq = this.meta.snapshotSeq;
    const p = this.snapshotPath();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.readers--;
      void this.runPendingDeletes();
    };
    try {
      const fh = await fsp.open(p, 'r');
      const size = (await fh.stat()).size;
      return { fh, size, seq, release };
    } catch (e) {
      release();
      throw e;
    }
  }

  private async runPendingDeletes(): Promise<void> {
    if (this.readers > 0 || this.pendingDeletes.length === 0) return;
    const list = this.pendingDeletes;
    this.pendingDeletes = [];
    for (const f of list) await fsp.rm(f, { force: true }).catch(() => {});
  }

  // ── 활동 시각·삭제·닫기 ──────────────────────────────────

  touch(): void {
    this.lastUsed = Date.now();
    if (Date.now() - this.meta.lastActiveAt > 60 * 60 * 1000) void this.serial(() => this.touchMaybe());
  }

  /** 마지막 활동 시각을 한 시간에 한 번만 meta.json 에 적는다(GC 기준). */
  private async touchMaybe(): Promise<void> {
    if (this.deleted || Date.now() - this.meta.lastActiveAt < 60 * 60 * 1000) return;
    const meta = { ...this.meta, lastActiveAt: Date.now() };
    await writeFileAtomic(path.join(this.dir, 'meta.json'), JSON.stringify(meta));
    this.meta = meta;
  }

  /** 공유를 끝낸다: 큐를 비우고 디렉터리를 휴지통으로 옮겨 지운다. */
  destroy(trashDir: string): Promise<void> {
    this.deleted = true;
    return this.serial(async () => {
      for (const p of this.pending) p.reject(new Error('share deleted'));
      this.pending = [];
      await this.logFh.close().catch(() => {});
      const dst = path.join(trashDir, `${this.id}-${randomBytes(4).toString('hex')}`);
      try {
        await fsp.rename(this.dir, dst);
      } catch {
        await fsp.rm(this.dir, { recursive: true, force: true }).catch(() => {});
        return;
      }
      await fsp.rm(dst, { recursive: true, force: true }).catch(() => {});
    });
  }

  /** 메모리에서 내린다(디스크는 그대로). 쓰기 큐가 빈 뒤에 닫는다. */
  unload(): Promise<void> {
    return this.serial(async () => {
      await this.logFh.close().catch(() => {});
    });
  }

  isIdle(): boolean {
    return this.attached === 0 && this.readers === 0 && this.pending.length === 0 && !this.flushQueued;
  }

  /** 끝나지 않은 쓰기를 기다린다(종료 시). */
  drain(): Promise<void> {
    return this.serial(async () => {});
  }
}

/** 여러 공유를 관리한다: 지연 적재, 쉬는 공유 내리기, 오래된 공유 GC. */
export class Store {
  readonly sharesDir: string;
  readonly tmpDir: string;
  readonly trashDir: string;
  private loaded = new Map<string, Promise<Share | null>>();
  /** 공유 데이터 전체 바이트(대략 — 시작·지우기·GC 때 다시 센다) */
  usedBytes = 0;
  /** 공유가 고장(로그 쓰기 실패)났을 때 — 허브가 소켓을 닫는다. */
  onShareBroken: ((id: string, err: Error) => void) | null = null;

  constructor(
    readonly dataDir: string,
    readonly inlineOpMaxBytes: number,
  ) {
    this.sharesDir = path.join(dataDir, 'shares');
    this.tmpDir = path.join(dataDir, 'tmp');
    this.trashDir = path.join(dataDir, 'trash');
  }

  async init(): Promise<void> {
    await fsp.mkdir(this.sharesDir, { recursive: true });
    await fsp.rm(this.tmpDir, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(this.trashDir, { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(this.tmpDir, { recursive: true });
    await fsp.mkdir(this.trashDir, { recursive: true });
    await this.recount();
  }

  /** 디스크를 다시 세어 사용량을 맞춘다 */
  async recount(): Promise<void> {
    this.usedBytes = await dirBytes(this.sharesDir);
  }

  tmpFile(): string {
    return path.join(this.tmpDir, randomBytes(12).toString('hex'));
  }

  async create(init: { filename: string; format: DocFormat; docTmpPath: string }) {
    const size = await fsp.stat(init.docTmpPath).then((st) => st.size, () => 0);
    const r = await Share.create(this.sharesDir, init, this.inlineOpMaxBytes);
    this.usedBytes += size;
    this.loaded.set(r.share.id, Promise.resolve(r.share));
    this.wire(r.share);
    return r;
  }

  private wire(share: Share): void {
    share.onGrow = (n) => { this.usedBytes += n; };
    share.onBroken = (e) => {
      this.loaded.delete(share.id);
      void share.unload();
      this.onShareBroken?.(share.id, e);
    };
  }

  /** 공유를 찾는다. 없거나 형식이 틀리면 null. */
  get(id: string): Promise<Share | null> {
    if (!SHARE_ID_RE.test(id)) return Promise.resolve(null);
    let p = this.loaded.get(id);
    if (!p) {
      p = Share.load(path.join(this.sharesDir, id), this.inlineOpMaxBytes).then(
        (s) => {
          if (!s) this.loaded.delete(id);
          else this.wire(s);
          return s;
        },
        (e) => {
          this.loaded.delete(id);
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw e;
        },
      );
      this.loaded.set(id, p);
    }
    return p.then((s) => (s && !s.deleted && !s.broken ? s : null));
  }

  async delete(share: Share): Promise<void> {
    this.loaded.delete(share.id);
    await share.destroy(this.trashDir);
    void this.recount();
  }

  /** 소켓도 읽기도 없이 maxIdleMs 이상 쉰 공유를 메모리에서 내린다. */
  async unloadIdle(maxIdleMs: number): Promise<void> {
    const now = Date.now();
    for (const [id, p] of this.loaded) {
      const s = await p.catch(() => null);
      if (s && s.isIdle() && now - s.lastUsed > maxIdleMs) {
        this.loaded.delete(id);
        await s.unload();
      }
    }
  }

  /** ttlMs 넘게 활동이 없는 공유를 지운다. 지운 id 목록을 돌려준다. */
  async gc(ttlMs: number, isBusy: (id: string) => boolean): Promise<string[]> {
    const removed: string[] = [];
    const now = Date.now();
    let names: string[] = [];
    try {
      names = await fsp.readdir(this.sharesDir);
    } catch {
      return removed;
    }
    for (const name of names) {
      if (isBusy(name)) continue;
      const dir = path.join(this.sharesDir, name);
      const meta = await Share.readMeta(dir);
      let last: number;
      if (meta) {
        const loaded = this.loaded.get(name);
        const s = loaded ? await loaded.catch(() => null) : null;
        last = Math.max(meta.lastActiveAt, s ? s.lastUsed : 0);
      } else {
        // meta 없는 디렉터리 = 만들다 실패한 찌꺼기. 하루 지나면 지운다.
        const st = await fsp.stat(dir).catch(() => null);
        if (!st) continue;
        last = st.mtimeMs - ttlMs + 24 * 60 * 60 * 1000;
      }
      if (now - last <= ttlMs) continue;
      const s = await this.get(name).catch(() => null);
      if (s) {
        if (!s.isIdle()) continue;
        await this.delete(s);
      } else {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
      removed.push(name);
    }
    await this.recount();
    return removed;
  }

  async closeAll(): Promise<void> {
    for (const p of this.loaded.values()) {
      const s = await p.catch(() => null);
      if (s) await s.unload();
    }
    this.loaded.clear();
  }

  loadedShares(): Promise<Share | null>[] {
    return [...this.loaded.values()];
  }
}
