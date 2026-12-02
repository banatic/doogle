// 카드 전 흐름(대본 provider) — 모델이 받는 입력이 데이터 범위 정책을 넘지 않는지 함께 본다.
//  정책(카드 기능 LLM 데이터 범위): 만들 때 파일은 머리 줄 + 앞 3줄만, 초안의 민감 값은 가려서.
//  채울 때는 항목 이름·설명만(값은 자리표시자로 hub 가 넣는다), 민감 값은 도구 결과에서도 가린다.
//  1) 내 카드 → 새 카드 → 말로 만들기 + 명단 파일 → propose_card → 양식에 전체 줄 → 저장
//  2) 그 카드 고치기 → AI 로 고치기(민감 값은 가려서 보냄) → 가린 값이 그대로 돌아오면 원래 값을 지킨다
//  3) 카드를 문서 표에 끌어다 놓기(doogle:card-drop) → 채우기 턴 → 자리표시자로 표 칸 채우기
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assert, F, noErrors, sleep, startEnv, waitFor } from './lib.mjs';

const ROWS = [
  ['이름', '번호', '전화'],
  ['가나리', '1', '010-1111-0001'], ['나다리', '2', '010-1111-0002'], ['다라리', '3', '010-1111-0003'],
  ['라마리', '4', '010-1111-0004'], ['마바리', '5', '010-1111-0005'], ['바사리', '6', '010-1111-0006'], ['사아리', '7', '010-1111-0007'],
];

const click = (s, sel, text) => s.page.evaluate((q, t) => {
  const b = [...document.querySelectorAll(q)].find((x) => !t || x.textContent?.includes(t));
  if (!b) return false;
  b.click();
  return true;
}, sel, text ?? null);

export default async function test() {
  const env = await startEnv();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'doogle-cards-'));
  try {
    const csv = path.join(dir, '3학년 명렬.csv');
    await fs.writeFile(csv, ROWS.map((r) => r.join(',')).join('\n'));
    const s = await env.session();
    await s.openDocument(F('table-001.hwp'));
    const got = { turns: [] };
    s.agent.script = async (p) => {
      got.turns.push({ text: p.text, userText: p.userText });
      if (p.text.includes('사용자 요청:')) {
        if (p.text.includes('사용자 요청: 3학년 명렬')) {
          got.make = await p.call('propose_card', {
            name: '3학년 명렬', icon: 'list', kind: 'table',
            fields: [{ key: '이름' }, { key: '번호' }, { key: '전화', sensitive: true }],
            source: { dataStart: 1, columns: [0, 1, 2] },
          });
        } else if (p.text.includes('사용자 요청: 번호 설명')) {
          // 받은 초안(가린 값)을 그대로 돌려준다 — 화면이 원래 값을 지켜야 한다
          const m = /지금 초안[^\n]*\n(\{[\s\S]*?\})\s*$/m.exec(p.text);
          got.draftSeen = m?.[1] ?? null;
          got.edit = await p.call('propose_card', {
            name: '3학년 명렬', icon: 'list', kind: 'table',
            fields: [{ key: '이름' }, { key: '번호', desc: '출석 번호' }, { key: '전화', sensitive: true }],
          });
        }
        p.say('초안을 만들었습니다.');
        return;
      }
      // 채우기 턴 — 표 칸 세 곳에 자리표시자
      const id = /id=([A-Za-z0-9_-]+)/.exec(p.text)?.[1];
      got.fillId = id;
      for (const [i, cell] of [[1, 8], [2, 29], [3, 50]]) {
        const r = await p.call('insert_text', { expectedRevision: await p.rev(), sectionIdx: 0, paraIdx: 0, charOffset: 0, cell: { paraIdx: 1, controlIdx: 0, cellIdx: cell }, text: `{{card:${id}.rows[${i}].이름}} {{card:${id}.rows[${i}].전화}}` });
        got[`fill${i}`] = r;
      }
      got.read = await p.call('read_card', { card: id, maxRows: 10 });
      p.say('채웠습니다.');
    };

    // 1) 새 카드 — 말로 + 파일
    await click(s, 'button[aria-label="내 카드"]');
    await waitFor(() => s.page.evaluate(() => !!document.querySelector('.dg-shelf-new, .dg-kc-new')), 10_000, '카드 판이 열리지 않았다');
    await click(s, '.dg-shelf-new, .dg-kc-new');
    await waitFor(() => s.page.evaluate(() => !!document.querySelector('.dg-card-editor .dg-ce-choice')), 5000, '카드 편집이 열리지 않았다');
    await click(s, '.dg-card-editor .dg-ce-choice', '말로 설명');
    await sleep(200);
    await s.page.evaluate(() => {
      const ta = document.querySelector('.dg-card-editor .dg-ce-textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, '3학년 명렬 카드 만들어 줘');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const fileInput = await s.page.$('.dg-card-editor input[type=file]');
    await fileInput.uploadFile(csv);
    await sleep(300);
    const turn1 = s.recorder.nextTurnEnd();
    assert.ok(await click(s, '.dg-card-editor .dg-btn-primary', '초안 만들기'), '초안 만들기 단추가 없다');
    await turn1;
    await waitFor(() => s.page.evaluate(() => !!document.querySelector('.dg-card-editor .dg-ce-name')), 10_000, '초안이 양식으로 오지 않았다');
    assert.ok(got.make?.ok, `propose_card: ${JSON.stringify(got.make)}`);
    const sent1 = got.turns[0].text;
    for (const r of ROWS.slice(0, 4)) assert.ok(sent1.includes(r.join(' | ')) || sent1.includes(r[0]), `머리 줄·앞 3줄이 모델로 가야 한다: ${r[0]}`);
    for (const r of ROWS.slice(4)) assert.ok(!sent1.includes(r[0]) && !sent1.includes(r[2]), `넷째 줄 뒤(${r[0]})가 모델로 갔다 — 정책 위반`);
    await sleep(300);
    assert.ok(await click(s, '.dg-card-editor .dg-btn-primary', '저장'), '저장 단추가 없다');
    await waitFor(async () => (await s.hub.cards.list()).length === 1, 10_000, '카드가 저장되지 않았다');
    const card = (await s.hub.cards.list())[0];
    const full = await s.hub.cards.get(card.id);
    assert.equal(full.rows?.length, 7, `파일의 모든 줄이 카드에 들어가야 한다: ${JSON.stringify(full.rows)}`);
    assert.deepEqual(full.rows[6], ['사아리', '7', '010-1111-0007']);
    noErrors(s, '카드 만들기');

    // 2) 고치기 — 초안은 가려서, 가린 값은 지킨다
    await waitFor(() => s.page.evaluate(() => !!document.querySelector('.dg-kc-face')), 5000, '카드 판에 새 카드가 없다');
    await click(s, '.dg-kc-face');
    await waitFor(() => s.page.evaluate(() => !!document.querySelector('.dg-card-editor .dg-ce-fold')), 5000, '고치기 화면이 열리지 않았다');
    await click(s, '.dg-card-editor .dg-ce-fold');
    await sleep(200);
    await s.page.evaluate(() => {
      const ta = document.querySelector('.dg-card-editor .dg-ce-textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, '번호 설명을 넣어 줘');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const turn2 = s.recorder.nextTurnEnd();
    assert.ok(await click(s, '.dg-card-editor .dg-ce-ai .dg-btn', '고치기'), '고치기 단추가 없다');
    await turn2;
    await sleep(500);
    const sent2 = got.turns[1]?.text ?? '';
    assert.ok(!/010-1111-000\d/.test(sent2), `초안의 민감 값(전화)이 가리지 않고 모델로 갔다: ${sent2.slice(0, 500)}`);
    assert.ok(!sent2.includes('라마리'), '고치기 때 표 넷째 줄 뒤가 모델로 갔다');
    assert.ok(await click(s, '.dg-card-editor .dg-btn-primary', '저장'), '저장 단추가 없다');
    await sleep(800);
    const after = await s.hub.cards.get(card.id);
    assert.equal(after.fields.find((f) => f.key === '번호')?.desc, '출석 번호');
    assert.deepEqual(after.rows?.[0], ['가나리', '1', '010-1111-0001'], `고친 뒤 원래 값이 바뀌었다: ${JSON.stringify(after.rows?.[0])}`);
    assert.equal(after.rows?.length, 7);
    noErrors(s, '카드 고치기');
    await s.page.keyboard.press('Escape');

    // 3) 문서 표에 끌어다 놓기
    const before = await s.snapshot();
    const turn3 = s.recorder.nextTurnEnd();
    const dropped = await s.page.evaluate((id) => {
      const canvas = document.querySelector('#scroll-container canvas.document-page-canvas');
      const container = document.querySelector('#scroll-container');
      const r = canvas.getBoundingClientRect();
      const dt = new DataTransfer();
      dt.setData('application/x-doogle-card', id);
      const at = { clientX: r.x + r.width * 0.45, clientY: r.y + 230, bubbles: true, cancelable: true, dataTransfer: dt };
      container.dispatchEvent(new DragEvent('dragover', at));
      container.dispatchEvent(new DragEvent('drop', at));
      return true;
    }, card.id);
    assert.ok(dropped);
    await turn3;
    await sleep(500);
    const fillText = got.turns[2]?.text ?? '';
    assert.ok(fillText.includes('<doogle_cards'), '채우기 턴에 카드 안내가 없다');
    assert.ok(!ROWS.slice(1).some((r) => fillText.includes(r[0]) || fillText.includes(r[2])), `채우기 턴에 카드 값이 실렸다 — 정책 위반: ${fillText.slice(0, 600)}`);
    for (const i of [1, 2, 3]) assert.ok(got[`fill${i}`]?.ok, `채우기 ${i}: ${JSON.stringify(got[`fill${i}`]?.error)}`);
    const st = await s.structure();
    assert.match(st, /\[8 cs3[^\]]*\] 가나리 010-1111-0001/);
    assert.match(st, /\[50[^\]]*\] 다라리 010-1111-0003/);
    const back = JSON.stringify([got.fill1, got.fill2, got.fill3, got.read]);
    assert.ok(!/010-1111-000\d/.test(back), `민감 값(전화)이 도구 결과로 모델에 돌아갔다: ${back.slice(0, 500)}`);
    assert.notEqual(st, before.text);
    noErrors(s, '카드 끌어다 놓기');
    await s.alive('카드 흐름 끝');
  } finally {
    await env.close();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS cards-flow'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
