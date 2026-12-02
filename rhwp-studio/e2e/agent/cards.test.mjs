// 카드 — 내 카드를 대화에 붙이고, 대본 에이전트가 {{card:id.항목}} 자리표시자로 문서를 채운다.
//  - 문서에는 실제 값이 들어간다
//  - 모델에 돌아가는 도구 결과(바뀐 문단 글·뒤 읽기)에서 민감 항목은 가려진다
//  - 민감 카드가 붙은 대화에서는 render_page 가 꺼진다
//  - 없는 카드·없는 항목 자리표시자는 문서에 그대로 쓰지 않고 거절(문서 그대로)
import { assert, F, noErrors, sleep, startEnv, waitFor } from './lib.mjs';

export default async function test() {
  const env = await startEnv();
  try {
    const s = await env.session();
    await s.openDocument(F('table-001.hwp'));
    const card = await s.hub.cards.save({
      name: '내 정보', icon: 'person', kind: 'item',
      fields: [{ key: '성명', desc: '이름' }, { key: '전화', desc: '휴대전화', sensitive: true }],
      values: { 성명: '이서연', 전화: '010-1234-5678' },
    });
    // 내 카드 판을 열고 "대화에"
    await s.page.evaluate(() => document.querySelector('button[aria-label="내 카드"]').click());
    await waitFor(() => s.page.evaluate(() => document.querySelectorAll('.dg-kc .dg-kc-act').length > 0), 10_000, '카드 판에 카드가 없다');
    await s.page.evaluate(() => [...document.querySelectorAll('.dg-kc-act')].find((b) => b.textContent === '대화에').click());
    await sleep(300);
    const seen = {};
    s.agent.script = async ({ call, rev, say, text }) => {
      seen.block = /<doogle_cards[\s\S]*?<\/doogle_cards>/.exec(text)?.[0] ?? null;
      seen.w = await call('insert_text', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, text: `성명 {{card:${card.id}.성명}} 전화 {{card:${card.id}.전화}}` });
      seen.read = await call('get_text_range', { sectionIdx: 0, paraIdx: 0 });
      seen.render = await call('render_page', { pageIndex: 0 });
      seen.badCard = await call('insert_text', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '{{card:nope.성명}}' });
      seen.badKey = await call('insert_text', { expectedRevision: await rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, text: `{{card:${card.id}.주소}}` });
      say('채웠습니다.');
    };
    const before = await s.snapshot();
    const t = await s.send('내 정보로 첫 줄을 채워 줘');
    assert.equal(t.error, null, JSON.stringify(t.error));
    assert.ok(seen.w?.ok, JSON.stringify(seen.w));
    const docs = await s.docs();
    assert.equal(docs[0].first, '성명 이서연 전화 010-1234-5678', '문서에 실제 값이 들어가야 한다');
    const back = JSON.stringify([seen.w, seen.read]);
    assert.ok(!back.includes('010-1234-5678'), `민감 값이 모델로 돌아갔다: ${back.slice(0, 400)}`);
    assert.ok(back.includes('이서연'), '민감하지 않은 값까지 가렸다');
    assert.ok(!(seen.block ?? '').includes('010-1234-5678'), '카드 안내 블록에 민감 값이 실렸다');
    assert.equal(seen.render?.error?.code, 'NOT_AVAILABLE');
    assert.equal(seen.badCard?.ok, false);
    assert.equal(seen.badKey?.ok, false);
    assert.notEqual((await s.snapshot()).text, before.text);
    assert.equal((await s.docs())[0].first, '성명 이서연 전화 010-1234-5678', '잘못된 자리표시자가 문서를 바꿨다');
    noErrors(s, '카드');
    await s.alive('카드 끝');
  } finally { await env.close(); }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS cards'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
