// 공유 편집 기록기 — 문서 변경 호출을 op 로 묶고, 이식할 수 없는 호출은 문서 통째로 보내는지 고정한다.
// 실행: cd rhwp-studio && node --test src/share/__tests__/op-recorder.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { OpRecorder } from '../op-recorder.ts';
import { transformPosition, clampBodyPosition } from '../position-transform.ts';

class FakeBridge {
  constructor() { this.paras = ['hello', 'world']; this.calls = []; }
  insertText(sec, para, off, text) {
    this.calls.push('insertText');
    const p = this.paras[para];
    this.paras[para] = p.slice(0, off) + text + p.slice(off);
    return '{}';
  }
  deleteText(sec, para, off, n) { this.calls.push('deleteText'); const p = this.paras[para]; this.paras[para] = p.slice(0, off) + p.slice(off + n); return '{}'; }
  insertPicture(sec, para, off, bytes) { this.calls.push(`insertPicture:${bytes.length}`); }
  restoreSnapshot() { this.calls.push('restoreSnapshot'); }
  getParagraphLength(sec, para) { return this.paras[para].length; }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const bridge = new FakeBridge();
  const ops = [];
  let before = 0;
  const rec = new OpRecorder(bridge, {
    beforeLocalMutation: () => { before++; },
    onLocalOp: (op) => ops.push(op),
    exportDocOp: () => ({ k: 'doc', format: 'hwp', b64: bridge.paras.join('|') }),
  });
  rec.install();
  return { bridge, ops, rec, before: () => before };
}

test('한 동작 안의 호출들을 op 하나로 묶는다', async () => {
  const { bridge, ops, before } = setup();
  bridge.insertText(0, 0, 5, '!');
  bridge.deleteText(0, 1, 0, 1);
  await tick();
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0], { k: 'calls', calls: [{ m: 'insertText', a: [0, 0, 5, '!'] }, { m: 'deleteText', a: [0, 1, 0, 1] }] });
  assert.equal(before(), 1, '묶음의 첫 호출 직전에 한 번만 알린다');
  assert.deepEqual(bridge.paras, ['hello!', 'orld']);
});

test('바이트 인자는 base64 로 실어 보내고, 다시 실행하면 같은 결과가 된다', async () => {
  const a = setup();
  a.bridge.insertPicture(0, 0, 0, new Uint8Array([1, 2, 3]));
  await tick();
  const wire = JSON.parse(JSON.stringify(a.ops[0]));
  const b = setup();
  b.rec.replayCalls(wire);
  await tick();
  assert.deepEqual(b.bridge.calls, ['insertPicture:3']);
  assert.equal(b.ops.length, 0, '다시 실행한 호출은 내 편집으로 기록하지 않는다');
});

test('엔진 스냅샷 되살리기(실행 취소)가 섞이면 결과 문서 전체를 보낸다', async () => {
  const { bridge, ops } = setup();
  bridge.restoreSnapshot(3);
  bridge.insertText(0, 0, 0, 'X');
  await tick();
  assert.equal(ops.length, 1);
  assert.equal(ops[0].k, 'doc');
  assert.equal(ops[0].b64, 'Xhello|world');
});

test('silently 안의 호출은 기록하지 않는다(동기화 엔진의 되돌리기)', async () => {
  const { bridge, ops, rec } = setup();
  rec.silently(() => bridge.restoreSnapshot(1));
  await tick();
  assert.equal(ops.length, 0);
});

test('uninstall 하면 원래 메서드로 돌아간다', async () => {
  const { bridge, ops, rec } = setup();
  rec.uninstall();
  bridge.insertText(0, 0, 0, 'a');
  await tick();
  assert.equal(ops.length, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(bridge, 'insertText'), false);
});

test('남이 같은 문단 앞에 글을 넣거나 지우면 내 캐럿이 따라간다', () => {
  const info = { paragraphLength: () => 10, paragraphCount: () => 5, sectionCount: () => 1 };
  const pos = { sectionIndex: 0, paragraphIndex: 2, charOffset: 4 };
  transformPosition(pos, 'insertText', [0, 2, 1, 'abc'], info);
  assert.equal(pos.charOffset, 7);
  transformPosition(pos, 'insertText', [0, 2, 9, 'z'], info);
  assert.equal(pos.charOffset, 7, '뒤쪽 삽입은 영향 없음');
  transformPosition(pos, 'deleteText', [0, 2, 5, 10], info);
  assert.equal(pos.charOffset, 5, '캐럿을 덮는 삭제는 삭제 시작점으로');
  transformPosition(pos, 'splitParagraph', [0, 2, 3], info);
  assert.deepEqual([pos.paragraphIndex, pos.charOffset], [3, 2]);
  transformPosition(pos, 'mergeParagraph', [0, 3], { ...info, paragraphLength: () => 3 });
  assert.deepEqual([pos.paragraphIndex, pos.charOffset], [2, 5]);
  transformPosition(pos, 'splitParagraph', [0, 0, 0], info);
  assert.equal(pos.paragraphIndex, 3, '앞 문단이 나뉘면 한 칸 내려간다');
});

test('없어진 자리는 문서 안으로 끌어온다', () => {
  const info = { paragraphLength: (s, p) => (p === 1 ? 4 : 9), paragraphCount: () => 2, sectionCount: () => 1 };
  const pos = { sectionIndex: 0, paragraphIndex: 7, charOffset: 3 };
  assert.ok(clampBodyPosition(pos, info));
  assert.deepEqual(pos, { sectionIndex: 0, paragraphIndex: 1, charOffset: 4 });
});
