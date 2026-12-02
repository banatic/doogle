// 사용자와 에이전트가 같은 문서를 함께 고칠 때 — 한글 조합 중 에이전트 쓰기, 사용자 타자 사이사이 에이전트 쓰기,
// 턴 사이 직접 고침 → "직접 고침" 지점 → 되돌아가도 직접 고친 것이 남는다.
import { assert, F, noErrors, sleep, startEnv } from './lib.mjs';

/** 쪽을 눌러 편집기에 초점을 주고 Ctrl+Home 으로 문서 맨 앞에 캐럿을 둔다 */
async function clickBodyEnd(s) {
  const box = await s.page.evaluate(() => { const c = document.querySelector('#scroll-container canvas.document-page-canvas'); const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 400) }; });
  await s.page.mouse.click(box.x, box.y);
  await sleep(150);
  await s.page.keyboard.down('Control'); await s.page.keyboard.press('Home'); await s.page.keyboard.up('Control');
  await sleep(150);
}

export async function imeWhileAgentWrites(env) {
  const s = await env.session();
  await s.openDocument(F('biz_plan.hwp'));
  await clickBodyEnd(s);
  const cdp = await s.page.target().createCDPSession();
  // 조합 시작: "한"
  await cdp.send('Input.imeSetComposition', { text: 'ㅎ', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: '하', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 });
  // 조합 중에 에이전트가 다른 문단을 고친다
  const w = await s.w('replace_all', { query: 'OO', replacement: '한빛' });
  assert.ok(w.ok, JSON.stringify(w.error));
  await s.alive('조합 중 에이전트 쓰기');
  await cdp.send('Input.insertText', { text: '한' });
  await sleep(400);
  await s.alive('조합 확정');
  const st = await s.structure();
  assert.ok(st.includes('한빛'), '에이전트 편집이 사라졌다');
  assert.ok(!st.includes('OO교육'), '에이전트 편집이 반만 들어갔다');
  const count = (st.match(/한/g) ?? []).length;
  assert.ok(count >= 1);
  noErrors(s, '조합 중 에이전트 쓰기');
  await s.close();
}

export async function typingInterleaved(env) {
  const s = await env.session();
  await s.openDocument(F('table-001.hwp'));
  await clickBodyEnd(s);
  const typed = 'abcdefghij';
  for (let i = 0; i < typed.length; i++) {
    await s.page.keyboard.type(typed[i]);
    if (i % 2 === 1) {
      const w = await s.w('insert_text', { cell: { paraIdx: 1, controlIdx: 0, cellIdx: 8 }, sectionIdx: 0, paraIdx: 0, charOffset: 0, text: String(i) });
      assert.ok(w.ok, JSON.stringify(w.error));
    }
  }
  await sleep(400);
  await s.alive('사이사이 쓰기');
  const st = await s.structure();
  assert.ok(st.includes(typed), `사용자가 친 글이 온전하지 않다: ${st.split('\n').slice(0, 5).join(' / ')}`);
  assert.match(st, /\[8 cs3[^\]]*\] 97531/);
  noErrors(s, '타자 사이 에이전트 쓰기');
  await s.close();
}

export async function manualBetweenTurns(env) {
  const s = await env.session();
  await s.openDocument(F('table-001.hwp'));
  s.agent.script = async ({ userText, write, say }) => {
    await write('insert_text', { cell: { paraIdx: 1, controlIdx: 0, cellIdx: 8 }, sectionIdx: 0, paraIdx: 0, charOffset: 0, text: userText.slice(-1) });
    say('네.');
  };
  await s.send('칸에 A');
  await clickBodyEnd(s);
  await s.page.keyboard.type('MANUAL');
  await sleep(300);
  await s.send('칸에 B');
  const nodes = await s.page.evaluate(() => window.__doogleRuntime.history.nodes().map((n) => `${n.kind}:${n.label}`));
  assert.ok(nodes.includes('manual:직접 고침'), `턴 사이 직접 고친 것이 지점으로 남지 않았다: ${JSON.stringify(nodes)}`);
  // 첫 턴 상태로 → MANUAL 이 빠진다. 직접 고침 지점으로 → MANUAL 이 돌아온다
  await s.page.evaluate(() => document.querySelectorAll('.dg-turn')[0].querySelector('.dg-run-go').click());
  await sleep(600);
  let st = await s.structure();
  assert.ok(!st.includes('MANUAL'));
  await s.page.evaluate(() => document.querySelector('button[aria-label="문서 갈래"]').click());
  await sleep(200);
  const id = await s.page.evaluate(() => window.__doogleRuntime.history.nodes().find((n) => n.kind === 'manual').id);
  await s.page.evaluate((x) => document.querySelector(`.dg-branch-row[data-id="${x}"]`).click(), id);
  await sleep(600);
  st = await s.structure();
  assert.ok(st.includes('MANUAL'), '직접 고침 지점으로 돌아갔는데 직접 친 글이 없다');
  assert.ok(!/\[8 cs3\] BA/.test(st));
  noErrors(s, '턴 사이 직접 고침');
  await s.close();
}

/** 에이전트 쓰기 뒤 사용자가 고쳤으면 에이전트의 undo 는 UNDO_BLOCKED — 사용자 편집을 지우지 않는다 */
export async function undoBlockedAfterUserEdit(env) {
  const s = await env.session();
  await s.openDocument(F('table-001.hwp'));
  const r = {};
  s.agent.script = async ({ call, rev, write, say, userText }) => {
    if (userText === '쓰기') { await write('insert_text', { cell: { paraIdx: 1, controlIdx: 0, cellIdx: 8 }, sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'AGENT' }); say('네.'); return; }
    r.undo = await call('undo', { expectedRevision: await rev() });
    say('되돌리기 시도');
  };
  await s.send('쓰기');
  await clickBodyEnd(s);
  await s.page.keyboard.type('USER');
  await sleep(300);
  const before = await s.snapshot();
  await s.send('되돌려');
  assert.equal(r.undo?.error?.code, 'UNDO_BLOCKED', JSON.stringify(r.undo));
  assert.equal((await s.snapshot()).text, before.text, 'UNDO_BLOCKED 인데 문서가 바뀌었다');
  noErrors(s, 'undo 막힘');
  await s.close();
}

export default async function test() {
  const env = await startEnv();
  const failures = [];
  const only = process.env.E2E_ONLY;
  try {
    for (const [name, fn] of [['한글 조합 중 에이전트 쓰기', imeWhileAgentWrites], ['타자 사이 에이전트 쓰기', typingInterleaved], ['턴 사이 직접 고침', manualBetweenTurns], ['사용자 편집 뒤 에이전트 undo', undoBlockedAfterUserEdit]]) {
      if (only && !fn.name.includes(only)) continue;
      try { await fn(env); console.error(`  ok ${name}`); } catch (e) { failures.push(`${name}: ${e.message}`); console.error(`  FAIL ${name}`); }
    }
  } finally { await env.close(); }
  assert.equal(failures.length, 0, failures.join('\n'));
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS concurrent'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
