// 공유 동시 편집 동기화 엔진 — 여러 참여자가 동시에 편집해도 모두 같은 문서가 되는지(수렴) 고정한다.
// 실행: cd rhwp-studio && node --test src/share/__tests__/share-sync.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { ShareSync } from '../share-sync.ts';
import { encodeArg, decodeArg, isShareOp } from '../op-codec.ts';

/** 문자열 하나가 문서인 가짜 엔진. 호출: ins(pos, text), del(pos, n), boom() */
class FakeDoc {
  constructor(text) { this.text = text; this.snaps = new Map(); this.next = 1; this.generation = 0; }
  call(m, a) {
    if (m === 'ins') {
      const [pos, t] = a;
      if (pos > this.text.length) throw new Error('out of range');
      this.text = this.text.slice(0, pos) + t + this.text.slice(pos);
    } else if (m === 'del') {
      const [pos, n] = a;
      if (pos + n > this.text.length) throw new Error('out of range');
      this.text = this.text.slice(0, pos) + this.text.slice(pos + n);
    } else if (m === 'boom') {
      throw new Error('boom');
    }
  }
  apply(op, _origin, onCall) {
    if (op.k === 'doc') { this.text = op.b64; this.snaps.clear(); this.generation++; return { reloaded: true }; }
    for (const c of op.calls) { onCall?.(c.m, c.a); this.call(c.m, c.a); }
    return { reloaded: false };
  }
  save() { const id = this.next++; this.snaps.set(id, this.text); return id; }
  restore(id) {
    if (!this.snaps.has(id)) throw new Error(`no snapshot ${id}`);
    this.text = this.snaps.get(id);
  }
  discard(id) { this.snaps.delete(id); }
}

/** 가짜 엔진의 위치 고치기 — 남의 ins/del 앞뒤로 내 ins/del 위치를 옮긴다 */
function fakeTransform(target, m, a) {
  if (target.m !== 'ins' && target.m !== 'del') return;
  const pos = target.a[0];
  if (m === 'ins' && a[0] < pos) target.a[0] = pos + a[1].length;
  else if (m === 'del' && a[0] < pos) target.a[0] = pos - Math.min(a[1], pos - a[0]);
}

/** 순서를 매기는 서버 + 메시지 지연을 마음대로 조절하는 망 */
class FakeNet {
  constructor({ transform = true } = {}) { this.log = []; this.clients = []; this.seen = new Set(); this.transform = transform; this.rejects = 0; }
  join(id, initial) {
    const doc = new FakeDoc(initial);
    const inbox = [];
    const outbox = [];
    const sync = new ShareSync({
      clientId: id, headSeq: 0, doc,
      transport: { send: (msg) => outbox.push(msg) },
      hooks: { onApplyError: () => {}, transformCall: this.transform ? fakeTransform : undefined },
    });
    const c = { id, doc, sync, inbox, outbox, delivered: 0 };
    this.clients.push(c);
    return c;
  }
  /** 클라이언트 하나의 보낸 편지함에서 하나를 서버로 */
  upload(c) {
    const msg = c.outbox.shift();
    if (!msg) return false;
    const key = `${c.id}|${msg.clientOpId}`; // 진짜 서버처럼 사람마다 따로 센다
    if (this.seen.has(key)) return true;
    // 진짜 서버처럼 낡은 문서 기준 op 는 거절한다
    if (msg.baseSeq < this.log.length) { this.rejects++; c.sync.rejected(msg.clientOpId, this.log.length); return true; }
    this.seen.add(key);
    this.log.push({ seq: this.log.length + 1, clientId: c.id, clientOpId: msg.clientOpId, op: msg.op });
    return true;
  }
  /** 서버 기록에서 다음 하나를 클라이언트에게 */
  download(c) {
    if (c.delivered >= this.log.length) return false;
    c.sync.receive(this.log[c.delivered++]);
    return true;
  }
  drain() {
    let moved = true;
    while (moved) {
      moved = false;
      for (const c of this.clients) while (this.upload(c)) moved = true;
      for (const c of this.clients) while (this.download(c)) moved = true;
    }
  }
}

/** 사용자 편집 — 실제 앱처럼 먼저 로컬에 적용하고 op 를 보낸다 */
function edit(c, calls) {
  c.sync.beforeLocalMutation();
  for (const call of calls) {
    try { c.doc.call(call.m, call.a); } catch { /* 로컬 실패도 op 로 보낸다 — 모두에게 같은 실패 */ }
  }
  c.sync.localOp({ k: 'calls', calls });
}

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

test('혼자 편집하면 메아리만 오고 문서는 그대로다', () => {
  const net = new FakeNet();
  const a = net.join('a', 'hello');
  edit(a, [{ m: 'ins', a: [5, '!'] }]);
  assert.equal(a.doc.text, 'hello!');
  net.drain();
  assert.equal(a.doc.text, 'hello!');
  assert.equal(a.sync.pendingCount, 0);
  assert.equal(a.doc.snaps.size, 0, '확인되면 스냅샷을 돌려준다');
});

test('둘이 동시에 쓰면 서버 순서대로 모두 같은 문서가 된다', () => {
  const net = new FakeNet();
  const a = net.join('a', 'abc');
  const b = net.join('b', 'abc');
  edit(a, [{ m: 'ins', a: [0, 'A'] }]);
  edit(b, [{ m: 'ins', a: [3, 'B'] }]);
  net.upload(b); // 서버는 b 를 먼저 받는다
  net.upload(a);
  net.drain();
  assert.equal(a.doc.text, b.doc.text);
  assert.equal(a.doc.text, 'AabcB');
  assert.equal(a.doc.snaps.size, 0);
  assert.equal(b.doc.snaps.size, 0);
});

test('무작위로 섞인 동시 편집 300번 — 셋 모두 수렴하고 스냅샷이 새지 않는다', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const r = rng(seed);
    const net = new FakeNet();
    const cs = ['a', 'b', 'c'].map((id) => net.join(id, 'base'));
    for (let step = 0; step < 40; step++) {
      const c = cs[Math.floor(r() * cs.length)];
      const roll = r();
      if (roll < 0.45) {
        const pos = Math.floor(r() * (c.doc.text.length + 1));
        edit(c, [{ m: 'ins', a: [pos, String.fromCharCode(97 + Math.floor(r() * 26))] }]);
      } else if (roll < 0.6 && c.doc.text.length > 0) {
        const pos = Math.floor(r() * c.doc.text.length);
        edit(c, [{ m: 'del', a: [pos, 1] }, { m: 'ins', a: [pos, 'X'] }]);
      } else if (roll < 0.63) {
        edit(c, [{ m: 'boom', a: [] }]);
      } else if (roll < 0.66) {
        // 문서 통째 op(되돌리기 등)
        c.sync.beforeLocalMutation();
        c.doc.text = `D${seed}-${step}`;
        c.sync.localOp({ k: 'doc', format: 'hwp', b64: c.doc.text });
      } else if (roll < 0.83) {
        net.upload(c);
      } else {
        net.download(c);
      }
    }
    net.drain();
    const texts = cs.map((c) => c.doc.text);
    assert.equal(new Set(texts).size, 1, `seed ${seed}: ${JSON.stringify(texts)}`);
    for (const c of cs) {
      assert.equal(c.sync.pendingCount, 0);
      assert.equal(c.doc.snaps.size, 0, `seed ${seed}: ${c.id} 스냅샷 누수`);
    }
  }
});

test('바쁜 동안(한글 조합 중) 온 남의 op 는 줄 세웠다가 나중에 적용한다', () => {
  const net = new FakeNet();
  const a = net.join('a', 'xy');
  const b = net.join('b', 'xy');
  let busy = true;
  a.sync.hooks.isBusy = () => busy;
  edit(b, [{ m: 'ins', a: [0, 'B'] }]);
  net.drain();
  assert.equal(a.doc.text, 'xy', '조합 중에는 적용하지 않는다');
  assert.equal(a.sync.deferredCount, 1);
  busy = false;
  a.sync.flushDeferred();
  assert.equal(a.doc.text, 'Bxy');
});

test('재연결 뒤 다시 보낸 op 는 서버가 한 번만 받는다', () => {
  const net = new FakeNet();
  const a = net.join('a', '');
  const b = net.join('b', '');
  edit(a, [{ m: 'ins', a: [0, 'q'] }]);
  net.upload(a);
  a.sync.resendPending(); // 메아리가 오기 전에 끊겼다고 치자
  net.drain();
  assert.equal(a.doc.text, 'q');
  assert.equal(b.doc.text, 'q');
});

test('인자 직렬화: 바이트·undefined·중첩을 되돌리고, 보낼 수 없는 값은 거절한다', () => {
  const bytes = new Uint8Array([0, 1, 254, 255]);
  const enc = encodeArg([1, 'a', bytes, { x: undefined, y: [true, null] }]);
  assert.ok(enc.ok);
  const back = decodeArg(JSON.parse(JSON.stringify(enc.value)));
  assert.deepEqual(back[2], bytes);
  assert.equal(back[3].x, undefined);
  assert.deepEqual(back[3].y, [true, null]);
  assert.equal(encodeArg(() => 1).ok, false);
  assert.equal(encodeArg(new Map()).ok, false);
  assert.equal(encodeArg(NaN).ok, false);
  assert.ok(isShareOp({ k: 'calls', calls: [{ m: 'insertText', a: [0] }] }));
  assert.ok(!isShareOp({ k: 'calls', calls: [{ m: 1 }] }));
});

test('남이 먼저 앞에 쓰면 내 op 는 거절되고, 위치를 고쳐 다시 보내 내 뜻대로 들어간다', () => {
  const net = new FakeNet();
  const a = net.join('a', 'abc');
  const b = net.join('b', 'abc');
  edit(a, [{ m: 'ins', a: [3, 'X'] }]); // a: 문단 끝에
  edit(b, [{ m: 'ins', a: [0, 'YY'] }]); // b: 문단 앞에
  net.upload(b);
  net.upload(a); // 거절된다
  assert.equal(net.rejects, 1);
  net.drain();
  assert.equal(a.doc.text, b.doc.text);
  assert.equal(a.doc.text, 'YYabcX', 'a 의 글은 여전히 끝에');
});

test('한 번에 하나씩만 보낸다 — 앞 것이 확인돼야 다음 것을 보낸다', () => {
  const net = new FakeNet();
  const a = net.join('a', '');
  edit(a, [{ m: 'ins', a: [0, '1'] }]);
  edit(a, [{ m: 'ins', a: [1, '2'] }]);
  assert.equal(a.outbox.length, 1);
  net.upload(a);
  net.download(a);
  assert.equal(a.outbox.length, 1);
  assert.equal(a.outbox[0].baseSeq, 1);
  net.drain();
  assert.equal(a.doc.text, '12');
});

test('다시 붙으며 같은 seq 가 두 번 와도(미뤄 둔 것 + 따라잡기) 한 번만 적용한다', () => {
  const net = new FakeNet();
  let busy = true;
  const a = net.join('a', 'x');
  a.sync = new ShareSync({ clientId: 'a', headSeq: 0, doc: a.doc, transport: { send: (m) => a.outbox.push(m) }, hooks: { isBusy: () => busy } });
  const op = { seq: 1, clientId: 'b', clientOpId: 'c:1', op: { k: 'calls', calls: [{ m: 'ins', a: [1, 'Y'] }] } };
  a.sync.receive(op);
  a.sync.receive(op); // 따라잡기로 또 왔다
  busy = false;
  a.sync.flushDeferred();
  assert.equal(a.doc.text, 'xY');
});

test('서버가 받지 않은 op(너무 큼 등)는 버리고 다시 맞추라고 알린다, 저장 실패는 다시 보낸다', () => {
  const doc = new FakeDoc('ab');
  const sent = [];
  const desync = [];
  const s = new ShareSync({ clientId: 'a', headSeq: 0, doc, transport: { send: (m) => { sent.push(m); } }, hooks: { onDesync: (r) => desync.push(r) } });
  s.beforeLocalMutation(); doc.call('ins', [0, 'Z']);
  const id = s.localOp({ k: 'calls', calls: [{ m: 'ins', a: [0, 'Z'] }] });
  s.opFailed(id, 'storage-error');
  assert.equal(s.pendingCount, 1);
  s.resendPending();
  assert.equal(sent.length, 2);
  s.opFailed(id, 'too-large');
  assert.equal(s.pendingCount, 0);
  assert.deepEqual(desync, ['op-too-large']);
});

test('확인된 상태로 못 돌아가면 남의 op 를 덧쌓지 않고 다시 맞추라고 알린다', () => {
  const doc = new FakeDoc('ab');
  const desync = [];
  const s = new ShareSync({ clientId: 'a', headSeq: 0, doc, transport: { send: () => {} }, hooks: { onDesync: (r) => desync.push(r) } });
  s.beforeLocalMutation(); doc.call('ins', [2, '!']);
  s.localOp({ k: 'calls', calls: [{ m: 'ins', a: [2, '!'] }] });
  doc.snaps.clear(); // 스냅샷이 사라졌다
  s.receive({ seq: 1, clientId: 'b', clientOpId: 'c:1', op: { k: 'calls', calls: [{ m: 'ins', a: [0, 'Q'] }] } });
  assert.equal(desync.length, 1);
  assert.equal(s.headSeq, 0, '적용하지 않았으니 head 도 그대로');
  // 서버 문서로 다시 연 뒤 내 op 를 다시 쌓는다
  doc.text = 'Qab'; doc.generation++;
  s.resetAfterReload(1);
  // 다시 맞출 때는 그 사이 op 를 모르므로 내 op 는 원래 위치 그대로 다시 쌓인다(모두에게 같다)
  assert.equal(doc.text, 'Qa!b');
  assert.equal(s.pendingCount, 1, '다시 보낼 차례');
});
