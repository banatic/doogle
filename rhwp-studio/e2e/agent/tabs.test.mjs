// 여러 문서 탭 — 에이전트는 요청을 보낸 문서를 고친다.
//  1) 응답 도중 다른 탭으로 옮겨도 편집은 시작한 문서에 들어가고, 초점 문서는 그대로다.
//  2) 응답 도중 고치던 문서의 탭을 닫으면, 남은 쓰기는 NO_DOCUMENT 로 끝난다 — 다른 열린 문서를 고치면 안 된다.
import { assert, F, gates, noErrors, sleep, startEnv, waitFor } from './lib.mjs';

async function openTwo(s) {
  await s.openDocument(F('table-001.hwp'));
  await s.openDocument(F('biz_plan.hwp'));
  await waitFor(async () => (await s.docs()).length === 2, 20_000, '탭이 둘이 되지 않았습니다');
  await s.clickTab('table-001');
  const docs = await s.docs();
  assert.ok(docs.find((d) => d.name.includes('table-001'))?.focused, `table-001 에 초점이 가야 한다: ${JSON.stringify(docs)}`);
  return docs;
}

export async function switchMidTurn(env) {
  const s = await env.session();
  const g = gates();
  try {
    const before = await openTwo(s);
    const results = [];
    s.agent.script = async ({ call, rev, say }) => {
      results.push(await call('insert_text', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '첫편집' }));
      await g.hold('mid');
      results.push(await call('insert_text', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '둘째편집' }));
      say('고쳤습니다.');
    };
    const turn = s.send('table-001 을 고쳐 줘');
    await waitFor(() => g.reached('mid'), 20_000, '대본이 mid 에 닿지 않았습니다');
    await s.clickTab('biz_plan');
    await s.alive('응답 도중 탭 전환');
    g.release('mid');
    const t = await turn;
    assert.equal(t.error, null, JSON.stringify(t.error));
    assert.ok(results.every((r) => r.ok), JSON.stringify(results));
    const after = await s.docs();
    const a0 = before.find((d) => d.name.includes('table-001'));
    const b0 = before.find((d) => d.name.includes('biz_plan'));
    const a1 = after.find((d) => d.name.includes('table-001'));
    const b1 = after.find((d) => d.name.includes('biz_plan'));
    assert.ok(b1.focused, 'biz_plan 이 초점이어야 한다');
    assert.equal(b1.hash, b0.hash, '초점을 옮긴 문서(biz_plan)가 바뀌었다');
    assert.notEqual(a1.hash, a0.hash, '고치던 문서(table-001)에 편집이 들어가지 않았다');
    assert.equal(a1.first, '둘째편집첫편집');
    await s.alive('턴 끝');
    // 돌아가면 그 문서의 지점(이 상태로)이 보인다
    await s.clickTab('table-001');
    await sleep(500);
    // (사이드바는 문서를 바꾸면 그 문서의 시작 화면으로 간다 — 설계) 문서 갈래에는 이 턴의 지점이 있어야 한다
    const nodes = await s.page.evaluate(() => window.__doogleRuntime?.history?.nodes?.().map((n) => `${n.kind}:${n.label}`));
    assert.ok(nodes.includes('agent:table-001 을 고쳐 줘'), `고친 문서의 갈래에 이 턴의 지점이 있어야 한다: ${JSON.stringify(nodes)}`);
    await s.clickTab('biz_plan');
    const nodesB = await s.page.evaluate(() => window.__doogleRuntime?.history?.nodes?.().map((n) => `${n.kind}:${n.label}`));
    assert.ok(!nodesB.some((n) => n.startsWith('agent:') || n.startsWith('manual:')), `초점만 옮긴 문서의 갈래에 지점이 생겼다: ${JSON.stringify(nodesB)}`);
    await s.clickTab('table-001');
    noErrors(s, '탭 전환');
  } finally { g.releaseAll(); }
}

export async function closeMidTurn(env) {
  const s = await env.session();
  const g = gates();
  try {
    const before = await openTwo(s);
    const results = [];
    s.agent.script = async ({ call, rev, say }) => {
      results.push(await call('insert_text', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '닫기전' }));
      await g.hold('mid');
      const info = await call('get_document_info', {});
      results.push(info);
      results.push(await call('insert_text', { expectedRevision: info.result?.revision ?? 0, sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '닫은뒤' }));
      results.push(await call('delete_paragraphs', { expectedRevision: info.result?.revision ?? 0, sectionIdx: 0, startParaIdx: 0, endParaIdx: 0 }));
      say('끝.');
    };
    const turn = s.send('table-001 을 고쳐 줘');
    await waitFor(() => g.reached('mid'), 20_000, '대본이 mid 에 닿지 않았습니다');
    const closed = await s.closeTab('table-001');
    await waitFor(async () => (await s.docs()).length === 1, 10_000, `탭이 닫히지 않았습니다 (확인 창 단추: ${JSON.stringify(closed)})`);
    await s.alive('응답 도중 탭 닫기');
    g.release('mid');
    const t = await turn;
    assert.equal(t.error, null, JSON.stringify(t.error));
    const after = await s.docs();
    const b0 = before.find((d) => d.name.includes('biz_plan'));
    const b1 = after.find((d) => d.name.includes('biz_plan'));
    assert.ok(b1, 'biz_plan 탭이 남아야 한다');
    assert.equal(b1.hash, b0.hash, `닫은 문서를 고치던 대화가 다른 문서(biz_plan)를 고쳤다: ${JSON.stringify(results.map((r) => r.ok ? 'ok' : r.error?.code))}`);
    assert.equal(results[0].ok, true);
    for (const r of results.slice(1)) assert.equal(r.error?.code, 'NO_DOCUMENT', `닫힌 뒤 호출: ${JSON.stringify(r).slice(0, 300)}`);
    await s.alive('턴 끝');
    // 다음 요청은 지금 문서(biz_plan)에 묶인다
    s.agent.script = async ({ call, rev, say }) => {
      results.push(await call('insert_text', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '새요청' }));
      say('네.');
    };
    await s.send('이제 이 문서를 고쳐 줘');
    assert.equal(results.at(-1).ok, true, JSON.stringify(results.at(-1)));
    const fin = await s.docs();
    assert.equal(fin[0].first, '새요청');
    noErrors(s, '탭 닫기');
  } finally { g.releaseAll(); }
}

export default async function test() {
  const env = await startEnv();
  try {
    await switchMidTurn(env);
    console.error('  ok 응답 도중 탭 전환');
    await closeMidTurn(env);
    console.error('  ok 응답 도중 탭 닫기');
  } finally { await env.close(); }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS tabs'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
