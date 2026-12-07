// 공유 서버 통합 테스트 — 실제 HTTP/WebSocket 으로 띄워서 돌린다.

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, appendFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import { loadConfig, type Config } from '../src/config.js';
import { createApp, type App } from '../src/app.js';

const HWPX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('fake hwpx body')]);
const HWPX2 = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('second snapshot')]);

function tmpData(): { dataDir: string; webRoot: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'doogle-share-'));
  const webRoot = path.join(root, 'web');
  mkdirSync(path.join(webRoot, 'assets'), { recursive: true });
  writeFileSync(path.join(webRoot, 'index.html'), '<!doctype html><title>두글</title>');
  writeFileSync(path.join(webRoot, 'assets', 'a.js'), 'console.log(1)');
  return { dataDir: path.join(root, 'data'), webRoot };
}

interface Running {
  app: App;
  base: string;
  wsBase: string;
  cfg: Config;
}

async function start(dirs: { dataDir: string; webRoot: string }, over: Record<string, string> = {}): Promise<Running> {
  const cfg = loadConfig(
    {
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: dirs.dataDir,
      WEB_ROOT: dirs.webRoot,
      PUBLIC_BASE_URL: 'https://share.example',
      RATE_CREATE_PER_HOUR: '1000',
      RATE_WS_PER_MINUTE: '6000',
      ...over,
    },
    'test',
  );
  const app = createApp(cfg);
  const port = await app.listen();
  return { app, base: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}`, cfg };
}

async function createShare(r: Running, body = HWPX) {
  const res = await fetch(`${r.base}/api/shares`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Doogle-Filename': encodeURIComponent('보고서 초안.hwpx'),
      'X-Doogle-Format': 'hwpx',
    },
    body,
  });
  assert.equal(res.status, 201);
  return (await res.json()) as {
    shareId: string;
    editToken: string;
    viewToken: string;
    ownerToken: string;
    editUrl: string;
    viewUrl: string;
  };
}

type Msg = Record<string, any>;

/** 받은 메시지를 모으고 조건을 기다릴 수 있는 테스트용 클라이언트. */
class TClient {
  ws: WebSocket;
  msgs: Msg[] = [];
  closed: { code: number; reason: string } | null = null;
  private waiters: (() => void)[] = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (d) => {
      this.msgs.push(JSON.parse(d.toString()));
      this.wake();
    });
    this.ws.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() };
      this.wake();
    });
    this.ws.on('error', () => {});
  }

  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  async until(pred: () => boolean, ms = 10_000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error(`시간 초과: closed=${JSON.stringify(this.closed)} ${JSON.stringify(this.msgs.slice(-3)).slice(0, 300)}`);
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  async open() {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }

  send(o: unknown) {
    this.ws.send(JSON.stringify(o));
  }

  ops() {
    return this.msgs.filter((m) => m.type === 'op');
  }

  async hello(token: string, name: string, afterSeq = 0, idKey = name) {
    await this.open();
    const known = ids.get(idKey);
    this.send({ type: 'hello', token, clientId: known?.clientId, resume: known?.resume, name, afterSeq });
    await this.until(() => this.msgs.some((m) => m.type === 'welcome') || this.closed !== null);
    const w = this.msgs.find((m) => m.type === 'welcome') as Msg;
    if (w) {
      ids.set(idKey, { clientId: w.clientId, resume: w.resume });
      names.set(w.clientId, name);
    }
    return w;
  }

  close() {
    this.ws.close();
  }
}

// 서버가 clientId 를 정한다 — 시험은 이름으로 다루고, 다시 붙을 때는 받은 증표(resume)로 같은 id 를 돌려받는다
const ids = new Map<string, { clientId: string; resume: string }>();
const names = new Map<string, string>();
const who = (id: string) => names.get(id) ?? id;

async function connect(r: Running, shareId: string, token: string, name: string, afterSeq = 0) {
  const c = new TClient(`${r.wsBase}/api/shares/${shareId}/ws`);
  const welcome = await c.hello(token, name, afterSeq, `${shareId}|${name}`);
  return { c, welcome };
}

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

test('health 와 정적 사이트(SPA 대체, 보안 헤더)', async () => {
  const r = await start(tmpData());
  try {
    const h = await fetch(`${r.base}/api/health`);
    assert.deepEqual(await h.json(), { ok: true, version: 'test' });
    const page = await fetch(`${r.base}/s/AAAAAAAAAAAAAAAAAAAAAA`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /두글/);
    assert.match(page.headers.get('content-security-policy') || '', /wasm-unsafe-eval/);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    const asset = await fetch(`${r.base}/assets/a.js`);
    assert.match(asset.headers.get('cache-control') || '', /immutable/);
    assert.equal((await fetch(`${r.base}/assets/missing.js`)).status, 404);
    assert.equal((await fetch(`${r.base}/..%2f..%2fetc/passwd`)).status === 200, true); // SPA 로 index 를 줄 뿐 밖을 읽지 않는다
    assert.doesNotMatch(await (await fetch(`${r.base}/..%2f..%2fetc/passwd`)).text(), /root:/);
  } finally {
    await r.app.close();
  }
});

test('생성 → 스냅숏 → 연산 왕복', async () => {
  const r = await start(tmpData());
  try {
    const s = await createShare(r);
    assert.match(s.shareId, /^[A-Za-z0-9_-]{22}$/);
    assert.match(s.editToken, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(s.editUrl, `https://share.example/s/${s.shareId}#t=${s.editToken}`);

    const snap = await fetch(`${r.base}/api/shares/${s.shareId}/snapshot`, { headers: auth(s.viewToken) });
    assert.equal(snap.status, 200);
    assert.equal(snap.headers.get('x-doogle-seq'), '0');
    assert.equal(snap.headers.get('x-doogle-format'), 'hwpx');
    assert.equal(decodeURIComponent(snap.headers.get('x-doogle-filename') || ''), '보고서 초안.hwpx');
    assert.deepEqual(Buffer.from(await snap.arrayBuffer()), HWPX);

    const { c, welcome } = await connect(r, s.shareId, s.editToken, 'alice');
    assert.equal(welcome.role, 'edit');
    assert.equal(welcome.headSeq, 0);
    c.send({ type: 'op', clientOpId: 'alice:1', op: { m: 'insertText', a: [0, 0, 0, '안녕'] } });
    c.send({ type: 'op', clientOpId: 'alice:2', op: { m: 'insertText', a: [0, 0, 2, '!'] } });
    await c.until(() => c.ops().length === 2);
    assert.deepEqual(
      c.ops().map((m) => [m.seq, who(m.clientId), m.clientOpId]),
      [
        [1, 'alice', 'alice:1'],
        [2, 'alice', 'alice:2'],
      ],
    );
    assert.deepEqual(c.ops()[0].op, { m: 'insertText', a: [0, 0, 0, '안녕'] });

    const ops = await (await fetch(`${r.base}/api/shares/${s.shareId}/ops?after=0`, { headers: auth(s.viewToken) })).json();
    assert.deepEqual(
      ops.ops.map((o: Msg) => [o.seq, who(o.clientId), o.op.m]),
      [
        [1, 'alice', 'insertText'],
        [2, 'alice', 'insertText'],
      ],
    );
    const after1 = await (await fetch(`${r.base}/api/shares/${s.shareId}/ops?after=1`, { headers: auth(s.editToken) })).json();
    assert.equal(after1.ops.length, 1);

    // 늦게 온 참가자는 afterSeq 뒤를 따라잡는다.
    const late = await connect(r, s.shareId, s.viewToken, 'bob', 1);
    assert.equal(late.welcome.role, 'view');
    assert.deepEqual(late.welcome.peers.map((p: Msg) => ({ clientId: who(p.clientId), name: p.name })), [{ clientId: 'alice', name: 'alice' }]);
    assert.notEqual(late.welcome.clientId, welcome.clientId, '서버가 사람마다 다른 id 를 준다');
    await late.c.until(() => late.c.ops().length === 1);
    assert.equal(late.c.ops()[0].seq, 2);
    await c.until(() => c.msgs.some((m) => m.type === 'peer-join' && who(m.clientId) === 'bob'));

    // presence 는 저장하지 않고 다른 참가자에게만 전달
    c.send({ type: 'presence', data: { caret: [0, 0, 3] } });
    await late.c.until(() => late.c.msgs.some((m) => m.type === 'presence'));
    const pres = late.c.msgs.find((m) => m.type === 'presence');
    assert.deepEqual({ ...pres, clientId: who(pres?.clientId) }, { type: 'presence', clientId: 'alice', data: { caret: [0, 0, 3] } });

    late.c.close();
    await c.until(() => c.msgs.some((m) => m.type === 'peer-leave' && who(m.clientId) === 'bob'));
    c.close();
  } finally {
    await r.app.close();
  }
});

test('세 클라이언트가 동시에 보내도 모두 같은 seq 순서를 받는다', async () => {
  const r = await start(tmpData());
  try {
    const s = await createShare(r);
    const names = ['a', 'b', 'c'];
    const cs = await Promise.all(names.map((n) => connect(r, s.shareId, s.editToken, n)));
    const N = 60;
    for (let i = 0; i < N; i++) {
      for (const [k, { c }] of cs.entries()) {
        c.send({ type: 'op', clientOpId: `${names[k]}:${i}`, op: { m: 'x', a: [names[k], i] } });
      }
    }
    for (const { c } of cs) await c.until(() => c.ops().length === N * 3);
    const seqs = cs.map(({ c }) => c.ops().map((m) => `${m.seq}|${m.clientOpId}`));
    assert.deepEqual(seqs[0], seqs[1]);
    assert.deepEqual(seqs[0], seqs[2]);
    assert.deepEqual(
      cs[0].c.ops().map((m) => m.seq),
      Array.from({ length: N * 3 }, (_, i) => i + 1),
    );
    // 각 클라이언트 안에서는 보낸 순서가 지켜진다
    for (const n of names) {
      const mine = cs[0].c.ops().filter((m) => who(m.clientId) === n).map((m) => m.op.a[1]);
      assert.deepEqual(mine, Array.from({ length: N }, (_, i) => i));
    }
    // HTTP 로 받은 것도 같은 순서
    const ops = await (await fetch(`${r.base}/api/shares/${s.shareId}/ops?after=0`, { headers: auth(s.editToken) })).json();
    assert.deepEqual(
      ops.ops.map((o: Msg) => `${o.seq}|${o.clientOpId}`),
      seqs[0],
    );
    for (const { c } of cs) c.close();
  } finally {
    await r.app.close();
  }
});

test('보기 토큰은 쓸 수 없고, 틀린 토큰은 404', async () => {
  const r = await start(tmpData());
  try {
    const s = await createShare(r);
    const { c, welcome } = await connect(r, s.shareId, s.viewToken, 'viewer');
    assert.equal(welcome.role, 'view');
    c.send({ type: 'op', clientOpId: 'viewer:1', op: { m: 'x' } });
    await c.until(() => c.msgs.some((m) => m.type === 'error'));
    assert.deepEqual(c.msgs.find((m) => m.type === 'error'), { type: 'error', code: 'readonly', clientOpId: 'viewer:1' });

    const put = await fetch(`${r.base}/api/shares/${s.shareId}/snapshot?seq=0`, {
      method: 'PUT',
      headers: auth(s.viewToken),
      body: HWPX2,
    });
    assert.equal(put.status, 404);
    assert.equal((await fetch(`${r.base}/api/shares/${s.shareId}`, { method: 'DELETE', headers: auth(s.editToken) })).status, 404);
    assert.equal((await fetch(`${r.base}/api/shares/${s.shareId}`, { method: 'DELETE', headers: auth(s.viewToken) })).status, 404);
    assert.equal((await fetch(`${r.base}/api/shares/${s.shareId}/snapshot`, { headers: auth('wrong') })).status, 404);
    assert.equal((await fetch(`${r.base}/api/shares/${s.shareId}/snapshot`)).status, 404);
    assert.equal((await fetch(`${r.base}/api/shares/AAAAAAAAAAAAAAAAAAAAAA/snapshot`, { headers: auth(s.editToken) })).status, 404);

    const bad = new TClient(`${r.wsBase}/api/shares/${s.shareId}/ws`);
    await bad.hello('nope', 'x');
    await bad.until(() => bad.closed !== null);
    assert.equal(bad.closed!.code, 4404);

    const ops = await (await fetch(`${r.base}/api/shares/${s.shareId}/ops?after=0`, { headers: auth(s.ownerToken) })).json();
    assert.deepEqual(ops, { ops: [] });
    c.close();
  } finally {
    await r.app.close();
  }
});

test('소유자가 지우면 소켓이 4410 으로 닫히고 데이터가 사라진다', async () => {
  const dirs = tmpData();
  const r = await start(dirs);
  try {
    const s = await createShare(r);
    const a = await connect(r, s.shareId, s.editToken, 'a');
    const b = await connect(r, s.shareId, s.viewToken, 'b');
    const del = await fetch(`${r.base}/api/shares/${s.shareId}`, { method: 'DELETE', headers: auth(s.ownerToken) });
    assert.equal(del.status, 200);
    await a.c.until(() => a.c.closed !== null);
    await b.c.until(() => b.c.closed !== null);
    assert.equal(a.c.closed!.code, 4410);
    assert.equal(b.c.closed!.code, 4410);
    assert.equal((await fetch(`${r.base}/api/shares/${s.shareId}/snapshot`, { headers: auth(s.ownerToken) })).status, 404);
    assert.equal(existsSync(path.join(dirs.dataDir, 'shares', s.shareId)), false);
  } finally {
    await r.app.close();
  }
});

test('재시작해도 연산과 seq 가 이어진다(깨진 꼬리는 잘라 냄)', async () => {
  const dirs = tmpData();
  let r = await start(dirs);
  const s = await createShare(r);
  {
    const { c } = await connect(r, s.shareId, s.editToken, 'a');
    for (let i = 1; i <= 5; i++) c.send({ type: 'op', clientOpId: `a:${i}`, op: { i } });
    await c.until(() => c.ops().length === 5);
    c.close();
  }
  await r.app.close();
  // 쓰다가 꺼진 것처럼 반쪽 줄을 붙인다
  appendFileSync(path.join(dirs.dataDir, 'shares', s.shareId, 'ops-0.jsonl'), '{"seq":6,"clientId":"a","clie');

  r = await start(dirs);
  try {
    const ops = await (await fetch(`${r.base}/api/shares/${s.shareId}/ops?after=0`, { headers: auth(s.editToken) })).json();
    assert.deepEqual(
      ops.ops.map((o: Msg) => o.op.i),
      [1, 2, 3, 4, 5],
    );
    const { c, welcome } = await connect(r, s.shareId, s.editToken, 'a', 5);
    assert.equal(welcome.headSeq, 5);
    c.send({ type: 'op', clientOpId: 'a:6', op: { i: 6 } });
    await c.until(() => c.ops().length === 1);
    assert.equal(c.ops()[0].seq, 6);
    c.close();
  } finally {
    await r.app.close();
  }
});

test('재전송한 clientOpId 는 다시 seq 를 받지 않는다(재시작 뒤에도)', async () => {
  const dirs = tmpData();
  let r = await start(dirs);
  const s = await createShare(r);
  {
    const { c } = await connect(r, s.shareId, s.editToken, 'a');
    c.send({ type: 'op', clientOpId: 'a:1', op: { i: 1 } });
    c.send({ type: 'op', clientOpId: 'a:1', op: { i: 1 } }); // 같은 연결에서 중복
    c.send({ type: 'op', clientOpId: 'a:2', op: { i: 2 } });
    await c.until(() => c.ops().length === 2);
    c.close();
  }
  // 재접속: 확인 못 받은 것으로 여기고 a:2 를 다시 보낸 뒤 a:3
  {
    const { c } = await connect(r, s.shareId, s.editToken, 'a', 1);
    await c.until(() => c.ops().length === 1); // 따라잡기로 seq 2(a:2) 메아리
    c.send({ type: 'op', clientOpId: 'a:2', op: { i: 2 } });
    c.send({ type: 'op', clientOpId: 'a:3', op: { i: 3 } });
    await c.until(() => c.ops().length === 2);
    assert.deepEqual(
      c.ops().map((m) => [m.seq, m.clientOpId]),
      [
        [2, 'a:2'],
        [3, 'a:3'],
      ],
    );
    c.close();
  }
  await r.app.close();
  r = await start(dirs);
  try {
    const { c } = await connect(r, s.shareId, s.editToken, 'a', 3);
    c.send({ type: 'op', clientOpId: 'a:3', op: { i: 3 } });
    c.send({ type: 'op', clientOpId: 'a:4', op: { i: 4 } });
    await c.until(() => c.ops().length === 1);
    await new Promise((res) => setTimeout(res, 100));
    assert.deepEqual(
      c.ops().map((m) => [m.seq, m.clientOpId]),
      [[4, 'a:4']],
    );
    c.close();
  } finally {
    await r.app.close();
  }
});

test('스냅숏 교체와 압축(재시작 뒤에도 유지)', async () => {
  const dirs = tmpData();
  let r = await start(dirs);
  const s = await createShare(r);
  {
    const { c } = await connect(r, s.shareId, s.editToken, 'a');
    for (let i = 1; i <= 6; i++) c.send({ type: 'op', clientOpId: `a:${i}`, op: { i } });
    await c.until(() => c.ops().length === 6);
    c.close();
  }
  const put = (seq: number, token: string, body = HWPX2) =>
    fetch(`${r.base}/api/shares/${s.shareId}/snapshot?seq=${seq}`, { method: 'PUT', headers: auth(token), body });
  assert.equal((await put(9, s.editToken)).status, 409); // head 보다 앞
  assert.equal((await put(4, s.editToken, Buffer.from('not a doc'))).status, 415);
  const ok = await put(4, s.editToken);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, stored: true, snapshotSeq: 4 });
  const stale = await put(3, s.ownerToken);
  assert.deepEqual(await stale.json(), { ok: true, stored: false, snapshotSeq: 4 });

  const check = async () => {
    const snap = await fetch(`${r.base}/api/shares/${s.shareId}/snapshot`, { headers: auth(s.viewToken) });
    assert.equal(snap.headers.get('x-doogle-seq'), '4');
    assert.deepEqual(Buffer.from(await snap.arrayBuffer()), HWPX2);
    const pruned = await fetch(`${r.base}/api/shares/${s.shareId}/ops?after=0`, { headers: auth(s.viewToken) });
    assert.equal(pruned.status, 410);
    assert.equal((await pruned.json()).snapshotSeq, 4);
    const rest = await (await fetch(`${r.base}/api/shares/${s.shareId}/ops?after=4`, { headers: auth(s.viewToken) })).json();
    assert.deepEqual(
      rest.ops.map((o: Msg) => [o.seq, o.op.i]),
      [
        [5, 5],
        [6, 6],
      ],
    );
  };
  await check();
  const dir = path.join(dirs.dataDir, 'shares', s.shareId);
  assert.deepEqual(readdirSync(dir).sort(), ['blobs', 'meta.json', 'ops-1.jsonl', 'snapshot-4.bin']);

  // 지워진 구간부터 따라잡으려는 소켓은 pruned 로 돌려보낸다
  const old = new TClient(`${r.wsBase}/api/shares/${s.shareId}/ws`);
  await old.hello(s.editToken, 'z', 2);
  await old.until(() => old.closed !== null);
  assert.equal(old.closed!.code, 4409);
  assert.equal(old.msgs.find((m) => m.type === 'error')?.code, 'pruned');

  await r.app.close();
  r = await start(dirs);
  try {
    await check();
    const { c, welcome } = await connect(r, s.shareId, s.editToken, 'a', 4);
    assert.equal(welcome.headSeq, 6);
    await c.until(() => c.ops().length === 2);
    c.send({ type: 'op', clientOpId: 'a:7', op: { i: 7 } });
    await c.until(() => c.ops().length === 3);
    assert.equal(c.ops()[2].seq, 7);
    c.close();
  } finally {
    await r.app.close();
  }
});

test('큰 연산은 따로 파일로 저장되고, 한도를 넘으면 too-large', async () => {
  const dirs = tmpData();
  let r = await start(dirs, { MAX_OP_BYTES: String(3 * 1024 * 1024), INLINE_OP_MAX_BYTES: String(256 * 1024) });
  const s = await createShare(r);
  const big = 'A'.repeat(2 * 1024 * 1024); // 그림 base64 흉내
  {
    const { c } = await connect(r, s.shareId, s.editToken, 'a');
    c.send({ type: 'op', clientOpId: 'a:1', op: { m: 'insertPicture', a: [big] } });
    c.send({ type: 'op', clientOpId: 'a:2', op: { m: 'insertPicture', a: ['B'.repeat(3.5 * 1024 * 1024)] } });
    c.send({ type: 'op', clientOpId: 'a:3', op: { m: 'small' } });
    await c.until(() => c.ops().length === 2 && c.msgs.some((m) => m.type === 'error'));
    assert.equal(c.msgs.find((m) => m.type === 'error')?.code, 'too-large');
    assert.equal(c.ops()[0].op.a[0].length, big.length);
    assert.equal(c.ops()[1].seq, 2);
    c.close();
  }
  assert.deepEqual(readdirSync(path.join(dirs.dataDir, 'shares', s.shareId, 'blobs')), ['1.json']);
  await r.app.close();
  r = await start(dirs, { MAX_OP_BYTES: String(3 * 1024 * 1024), INLINE_OP_MAX_BYTES: String(256 * 1024) });
  try {
    const ops = await (await fetch(`${r.base}/api/shares/${s.shareId}/ops?after=0`, { headers: auth(s.viewToken) })).json();
    assert.equal(ops.ops.length, 2);
    assert.equal(ops.ops[0].op.a[0], big);
    assert.equal(ops.ops[1].op.m, 'small');
    const { c } = await connect(r, s.shareId, s.viewToken, 'v');
    await c.until(() => c.ops().length === 2);
    assert.equal(c.ops()[0].op.a[0], big);
    c.close();
  } finally {
    await r.app.close();
  }
});

test('인증은 10초(설정값) 안에, 첫 메시지는 hello 여야 한다', async () => {
  const r = await start(tmpData(), { AUTH_TIMEOUT_MS: '300' });
  try {
    const s = await createShare(r);
    const idle = new TClient(`${r.wsBase}/api/shares/${s.shareId}/ws`);
    await idle.open();
    await idle.until(() => idle.closed !== null);
    assert.equal(idle.closed!.code, 4408);
    const rude = new TClient(`${r.wsBase}/api/shares/${s.shareId}/ws`);
    await rude.open();
    rude.send({ type: 'op', clientOpId: 'x', op: {} });
    await rude.until(() => rude.closed !== null);
    assert.equal(rude.closed!.code, 4400);
  } finally {
    await r.app.close();
  }
});

test('문서가 아닌 업로드와 너무 큰 업로드는 거절', async () => {
  const r = await start(tmpData(), { MAX_DOC_BYTES: '1000' });
  try {
    const bad = await fetch(`${r.base}/api/shares`, {
      method: 'POST',
      headers: { 'X-Doogle-Format': 'hwp' },
      body: Buffer.from('<html>evil</html>'),
    });
    assert.equal(bad.status, 415);
    const big = await fetch(`${r.base}/api/shares`, {
      method: 'POST',
      headers: { 'X-Doogle-Format': 'hwpx' },
      body: Buffer.concat([HWPX, Buffer.alloc(2000)]),
    }).catch(() => null);
    assert.ok(big === null || big.status === 413);
  } finally {
    await r.app.close();
  }
});

test('낡은 baseSeq 로 만든 연산은 reject — 고쳐서 다시 보내면 받는다', async () => {
  const r = await start(tmpData());
  try {
    const s = await createShare(r);
    const a = await connect(r, s.shareId, s.editToken, 'a');
    const b = await connect(r, s.shareId, s.editToken, 'b');
    a.c.send({ type: 'op', clientOpId: 'a:1', baseSeq: 0, op: { i: 'a1' } });
    await b.c.until(() => b.c.ops().length === 1);
    // b 는 seq 1 을 보기 전 문서(baseSeq 0)로 만든 연산을 보낸다 → 거절
    b.c.send({ type: 'op', clientOpId: 'b:1', baseSeq: 0, op: { i: 'b1' } });
    await b.c.until(() => b.c.msgs.some((m) => m.type === 'reject' && m.clientOpId === 'b:1'));
    const rej = b.c.msgs.find((m) => m.type === 'reject');
    assert.equal(rej?.headSeq, 1);
    // 같은 clientOpId 로 고쳐 보내면 seq 2 를 받는다(거절은 중복 목록에 남지 않는다)
    b.c.send({ type: 'op', clientOpId: 'b:1', baseSeq: 1, op: { i: 'b1-fixed' } });
    await a.c.until(() => a.c.ops().length === 2);
    assert.deepEqual(a.c.ops().map((m) => [m.seq, m.clientOpId]), [[1, 'a:1'], [2, 'b:1']]);
    assert.deepEqual(a.c.ops()[1].op, { i: 'b1-fixed' });
  } finally {
    await r.app.close();
  }
});

test('clientId 는 서버가 정한다 — 남의 id 를 대도 그 id 를 받지 못하고, 증표가 맞아야 돌려받는다', async () => {
  const r = await start(tmpData());
  try {
    const s = await createShare(r);
    const a = new TClient(`${r.wsBase}/api/shares/${s.shareId}/ws`);
    const wa = await a.hello(s.editToken, 'a', 0, 'spoof-a');
    // 공격자: a 의 id 를 대지만 증표가 없다/틀리다
    const x = new TClient(`${r.wsBase}/api/shares/${s.shareId}/ws`);
    await x.open();
    x.send({ type: 'hello', token: s.editToken, clientId: wa.clientId, resume: 'AAAA', name: 'x' });
    await x.until(() => x.msgs.some((m) => m.type === 'welcome'));
    const wx = x.msgs.find((m) => m.type === 'welcome')!;
    assert.notEqual(wx.clientId, wa.clientId, '남의 id 를 받으면 안 된다');
    assert.equal(a.closed, null, 'a 는 쫓겨나지 않는다');
    // 공격자가 a 와 같은 clientOpId 를 먼저 보내도 a 의 op 는 막히지 않는다
    x.send({ type: 'op', clientOpId: 'c:1', baseSeq: 0, op: { i: 'x' } });
    await a.until(() => a.ops().length === 1);
    a.send({ type: 'op', clientOpId: 'c:1', baseSeq: 1, op: { i: 'a' } });
    await a.until(() => a.ops().length === 2);
    assert.deepEqual(a.ops().map((m) => m.op.i), ['x', 'a']);
    // a 가 증표로 다시 붙으면 같은 id
    a.close();
    const a2 = new TClient(`${r.wsBase}/api/shares/${s.shareId}/ws`);
    const wa2 = await a2.hello(s.editToken, 'a', 2, 'spoof-a');
    assert.equal(wa2.clientId, wa.clientId);
  } finally {
    await r.app.close();
  }
});

test('보기 전용 연결은 큰 메시지를 보낼 수 없다', async () => {
  const r = await start(tmpData());
  try {
    const s = await createShare(r);
    const v = await connect(r, s.shareId, s.viewToken, 'viewer');
    v.c.send({ type: 'presence', data: 'x'.repeat(200 * 1024) });
    await v.c.until(() => v.c.closed !== null || v.c.msgs.some((m) => m.type === 'error' && m.code === 'too-large'));
  } finally {
    await r.app.close();
  }
});
