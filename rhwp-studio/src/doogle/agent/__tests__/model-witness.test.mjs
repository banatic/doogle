// 편집 오류 경계의 지문 증인 — 실패한 명령이 문서를 바꾸지 않았음을 증명했을 때만 막지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ModelWitness } from '../../../core/model-witness.ts';
import { CommandErrorBoundary } from '../../../core/command-error.ts';

function fakeDoc() {
  return {
    content: 'abc', documentGeneration: 1, rebuilds: 0, supported: true, rebuildOk: true,
    documentModelDigest() { return this.supported ? `d:${this.content}` : null; },
    rebuildDerivedState() { if (!this.rebuildOk) return false; this.rebuilds += 1; return true; },
  };
}

test('증인: 지문이 없으면 증명하지 못한다 — 뜬 뒤 그대로면 증명하고 파생 상태를 다시 만든다', () => {
  const doc = fakeDoc();
  const w = new ModelWitness(doc);
  assert.equal(w.proveUnchanged(), false, '아직 뜬 지문이 없다');
  assert.equal(w.capture(), true);
  assert.equal(w.proveUnchanged(), true);
  assert.equal(doc.rebuilds, 1, '증명되면 조판을 모델에서 다시 만든다');
  assert.equal(w.proveUnchanged(), true, '증명 뒤 지문을 새로 떠 둔다');
  w.dispose();
});

test('증인: 문서가 바뀌었거나, 편집 뒤 아직 못 떴거나, 다른 문서면 증명하지 못한다', () => {
  const doc = fakeDoc();
  const w = new ModelWitness(doc);
  w.capture();
  doc.content = 'abcX';
  assert.equal(w.proveUnchanged(), false, '명령이 문서를 바꾼 뒤 던졌다');
  assert.equal(doc.rebuilds, 0);
  doc.content = 'abc';
  assert.equal(w.proveUnchanged(), false, '어긋난 지문은 버린다 — 우연히 되돌아와도 다시 뜨기 전에는 모른다');

  w.capture();
  w.touch();
  assert.equal(w.proveUnchanged(), false, '성공한 편집 직후(다시 뜨기 전)에는 모른다');

  w.capture();
  doc.documentGeneration = 2;
  assert.equal(w.proveUnchanged(), false, '다른 문서의 지문으로 판정하지 않는다');
  w.dispose();
});

test('증인: 엔진이 지문을 모르거나 재구성에 실패하면 증명하지 못한다', () => {
  const doc = fakeDoc();
  const w = new ModelWitness(doc);
  doc.supported = false;
  assert.equal(w.capture(), false);
  assert.equal(w.proveUnchanged(), false);
  doc.supported = true;
  w.capture();
  doc.rebuildOk = false;
  assert.equal(w.proveUnchanged(), false, '편집 묶음이 열린 채 실패했다 등');
  doc.rebuildOk = true;
  assert.equal(w.proveUnchanged(), false, '실패한 뒤에는 지문을 버린다');
  w.dispose();
});

test('증인: 편집이 멎으면 스스로 지문을 뜬다 — 조용하지 않으면(조합 중) 미룬다', async () => {
  const doc = fakeDoc();
  let quiet = false;
  const w = new ModelWitness(doc, () => quiet);
  w.ensure();
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(w.proveUnchanged(), false, '조합 중에는 뜨지 않는다');
  quiet = true;
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(w.proveUnchanged(), true);
  w.dispose();
});

function boundary(published) {
  return new CommandErrorBoundary({
    generation: () => 1, refresh: async () => {}, probe: () => {}, publish: (p) => published.push(p),
  });
}
const checkpoint = (proved) => ({
  restoreEditing() {}, editingUnchanged: () => true, historyUnchanged: () => true, dirtyUnchanged: () => true,
  ...(proved === undefined ? {} : { provedUnchanged: () => { checkpoint.asked += 1; return proved; } }),
});
checkpoint.asked = 0;

test('경계: 결과를 모르는 실패도 문서가 그대로라고 증명되면 거절로 끝나고 막지 않는다', async () => {
  const published = [];
  const b = boundary(published);
  const report = await b.fail('insertText', new Error('잘못된 문단'), 'unknown', checkpoint(true), b.sessionId()).report;
  assert.equal(report.code, 'COMMAND_REJECTED');
  assert.equal(report.recovery, 'succeeded');
  assert.equal(b.state().status, 'ready');
  assert.doesNotThrow(() => b.assertReady());
  assert.equal(published.length, 1);
});

test('경계: 증명하지 못하면 종전대로 막는다 (증인 없음 · 증명 실패 · 증인이 던짐)', async () => {
  for (const cp of [checkpoint(undefined), checkpoint(false), { ...checkpoint(false), provedUnchanged() { throw new Error('x'); } }]) {
    const b = boundary([]);
    const report = await b.fail('insertText', new Error('x'), 'unknown', cp, b.sessionId()).report;
    assert.equal(report.code, 'INTEGRITY_UNKNOWN');
    assert.equal(b.state().status, 'blocked');
    assert.throws(() => b.assertReady());
  }
});

test('경계: 엔진 트랩은 증인에게 묻지 않고 막는다 · 편집 상태가 달라졌으면 증명돼도 막는다', async () => {
  const b = boundary([]);
  checkpoint.asked = 0;
  const trap = new WebAssembly.RuntimeError('unreachable');
  const report = await b.fail('insertText', trap, 'unknown', checkpoint(true), b.sessionId()).report;
  assert.equal(report.code, 'INTEGRITY_UNKNOWN');
  assert.equal(checkpoint.asked, 0, '트랩 뒤의 엔진은 부르지 않는다');
  assert.equal(b.state().status, 'blocked');

  const b2 = boundary([]);
  const moved = { ...checkpoint(true), historyUnchanged: () => false };
  const r2 = await b2.fail('insertText', new Error('x'), 'unknown', moved, b2.sessionId()).report;
  assert.equal(r2.code, 'INTEGRITY_UNKNOWN', '되돌리기 기록이 달라졌다');
  assert.equal(b2.state().status, 'blocked');
});

test('경계: 실패가 확정된 되돌리기("failed")는 증인으로 뒤집지 않는다', async () => {
  const b = boundary([]);
  const report = await b.fail('snapshot', new Error('x'), 'failed', checkpoint(true), b.sessionId()).report;
  assert.equal(report.code, 'ROLLBACK_FAILED');
  assert.equal(b.state().status, 'blocked');
});
