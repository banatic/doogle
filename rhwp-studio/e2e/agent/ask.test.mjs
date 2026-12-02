// 질문 카드(ask_user_question) — 에이전트가 묻고 턴을 끝내면 선택 단추가 살아나고, 고르면 그 답이 다음 요청으로 간다.
import { assert, F, noErrors, sleep, startEnv, waitFor } from './lib.mjs';

export default async function test() {
  const env = await startEnv();
  try {
    const s = await env.session();
    await s.openDocument(F('table-001.hwp'));
    const asked = {};
    s.agent.script = async ({ call, say, userText }) => {
      if (userText.includes('표 색')) {
        asked.r = await call('ask_user_question', { question: '어떤 색으로 칠할까요?', options: [{ label: '파랑' }, { label: '노랑', description: '밝은 노랑' }], allowOther: true });
        say('골라 주세요.');
        return;
      }
      asked.answer = userText;
      say(`${userText} 로 하겠습니다.`);
    };
    await s.send('표 색을 바꿔 줘');
    assert.ok(asked.r?.ok, JSON.stringify(asked.r));
    await waitFor(() => s.page.evaluate(() => document.querySelectorAll('.dg-ask .dg-ask-opt').length >= 2), 5000, '질문 카드가 없다');
    const done = s.recorder.nextTurnEnd();
    await s.page.evaluate(() => [...document.querySelectorAll('.dg-ask .dg-ask-opt')].find((b) => b.textContent.includes('노랑')).click());
    await done;
    await sleep(300);
    assert.match(String(asked.answer), /노랑/, `답이 다음 요청으로 가지 않았다: ${asked.answer}`);
    // 다시 누를 수 없다(한 번 답한 카드)
    const again = await s.page.evaluate(() => [...document.querySelectorAll('.dg-ask .dg-ask-opt')].every((b) => b.disabled));
    assert.ok(again, '답한 질문 카드의 단추가 아직 살아 있다');
    noErrors(s, '질문 카드');
    await s.alive('질문 카드 끝');
  } finally { await env.close(); }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS ask'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
