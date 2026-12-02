// 검토(스테이징) 기구 — 앱은 지금 검토 단계를 쓰지 않는다(모든 호출이 mode 'full'). 기구는 실행기 API 로 살아 있어
// 그 길(executeTool mode 'agent' + runtime.pending)로 본다: 거절 뒤 문서가 편집 전과 정확히 같은지, 하나씩/모두/섞어서,
// 대기 중 사용자 직접 편집·Ctrl+Z 뒤 거절.
import { assert, F, noErrors, sleep, startEnv } from './lib.mjs';

const T = 'stage';

async function stagedWrite(s, name, args) {
  const rev = (await s.exec('get_document_info', {}, { mode: 'agent', threadId: T })).result.revision;
  const r = await s.exec(name, { expectedRevision: rev, ...args }, { mode: 'agent', threadId: T });
  assert.ok(r.ok, `${name}: ${JSON.stringify(r.error)}`);
  assert.equal(r.result.staged, true);
  return r.result.changeSetId;
}

const pend = (s, op, arg) => s.page.evaluate((o, a) => {
  const p = window.__doogleRuntime.pending;
  try { return { ok: true, v: JSON.parse(JSON.stringify(p[o](a) ?? null)) }; } catch (e) { return { ok: false, e: String(e?.message ?? e) }; }
}, op, arg);

const WRITES = [
  ['insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '검토 시험' }],
  ['replace_all', { query: '킥오프', replacement: '착수' }],
  ['insert_paragraphs', { sectionIdx: 0, paraIdx: 1, where: 'after', paragraphs: ['표 아래 새 문단'] }],
  ['set_cell_props', { sectionIdx: 0, paraIdx: 1, controlIdx: 0, cellIdxs: [0, 1], cellProps: { fillColor: '#FFE699' } }],
  ['edit_table', { sectionIdx: 0, paraIdx: 1, controlIdx: 0, op: 'insert_row', rowIdx: 18, below: true }],
];

export default async function test() {
  const env = await startEnv();
  try {
    const s = await env.session();
    await s.openDocument(F('table-001.hwp'));
    const s0 = await s.snapshot();

    // 1) 모두 거절 → 원래와 정확히 같다
    const ids = [];
    for (const [n, a] of WRITES) ids.push(await stagedWrite(s, n, a));
    assert.equal((await pend(s, 'list', T)).v.length, WRITES.length);
    let r = await pend(s, 'rejectAll', T);
    assert.ok(r.ok, r.e);
    let now = await s.snapshot();
    assert.equal(now.text, s0.text, '모두 거절 뒤 구조가 편집 전과 다르다');
    assert.equal(now.bytes.h, s0.bytes.h, '모두 거절 뒤 HWP 바이트가 편집 전과 다르다');
    await s.alive('모두 거절');

    // 2) 중간 행부터 거절(뒤 행도 함께) → 그 행 직전 상태
    const ids2 = [];
    const snaps = [await s.snapshot()];
    for (const [n, a] of WRITES) { ids2.push(await stagedWrite(s, n, a)); snaps.push(await s.snapshot()); }
    r = await pend(s, 'rejectFrom', ids2[2]);
    assert.ok(r.ok, r.e);
    assert.equal(r.v.rejected, 3);
    now = await s.snapshot();
    assert.equal(now.text, snaps[2].text, '중간 행부터 거절한 뒤 그 행 직전과 다르다');
    // 3) 남은 첫 행 적용, 둘째 거절 → 첫 행만 남는다
    r = await pend(s, 'accept', ids2[0]); assert.ok(r.ok, r.e);
    r = await pend(s, 'rejectFrom', ids2[1]); assert.ok(r.ok, r.e);
    now = await s.snapshot();
    assert.equal(now.text, snaps[1].text, '적용 1 + 거절 1 뒤 문서가 첫 행 직후와 다르다');
    assert.equal((await pend(s, 'list', T)).v.length, 0);
    // 처음으로 (방금 적용한 묶음 되돌리기)
    const info = await pend(s, 'revertInfo');
    if (info.v) { r = await pend(s, 'revertAccepted'); assert.ok(r.ok, r.e); }
    assert.equal((await s.snapshot()).text, s0.text, '적용 묶음 되돌리기 뒤 원래와 다르다');

    // 4) 대기 중 사용자가 직접 타자 → 거절하면 그 사이 편집도 되돌아간다는 표시(userEditsReverted)
    await stagedWrite(s, 'insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'AI' });
    await s.page.mouse.click(700, 300);
    await s.page.keyboard.type('u');
    await sleep(300);
    const since = await pend(s, 'hasUserEditsSince');
    assert.equal(since.v, true, '대기 중 직접 편집을 알아채지 못했다');
    r = await pend(s, 'rejectAll', T);
    assert.ok(r.ok, r.e);
    assert.equal(r.v.userEditsReverted, true);
    assert.equal((await s.snapshot()).text, s0.text, '직접 편집이 낀 거절 뒤 원래와 다르다');

    // 5) 대기 중 Ctrl+Z → 거절해도 예외 없이 기준점(편집 전)으로
    await stagedWrite(s, 'insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'AI2' });
    await stagedWrite(s, 'replace_all', { query: '킥오프', replacement: '착수' });
    await s.page.mouse.click(700, 300);
    await s.page.keyboard.down('Control'); await s.page.keyboard.press('z'); await s.page.keyboard.up('Control');
    await sleep(300);
    r = await pend(s, 'rejectAll', T);
    assert.ok(r.ok, r.e);
    assert.equal((await s.snapshot()).text, s0.text, 'Ctrl+Z 가 낀 거절 뒤 원래와 다르다');

    // 6) 다른 대화의 쓰기는 대기 중이면 거절(DOCUMENT_WRITER_BUSY), 문서 그대로
    await stagedWrite(s, 'insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'T1' });
    const mid = await s.snapshot();
    const rev = (await s.exec('get_document_info', {})).result.revision;
    const other = await s.exec('insert_text', { expectedRevision: rev, sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'T2' }, { mode: 'agent', threadId: 'other' });
    assert.equal(other.error?.code, 'DOCUMENT_WRITER_BUSY');
    assert.equal((await s.snapshot()).text, mid.text);
    // undo 도구(에이전트 자기 편집 되돌리기)
    const u = await s.exec('undo', { expectedRevision: (await s.exec('get_document_info', {})).result.revision }, { mode: 'agent', threadId: T });
    assert.ok(u.ok, JSON.stringify(u.error));
    assert.equal((await s.snapshot()).text, s0.text, '에이전트 undo 뒤 원래와 다르다');
    noErrors(s, '검토 기구');
    await s.alive('끝');
  } finally { await env.close(); }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS staging'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
