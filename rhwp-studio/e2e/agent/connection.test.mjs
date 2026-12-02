// 턴 제어 — 멈추기 단추, 응답 도중 새 대화, hub 가 아예 사라짐. 멈춘 뒤 화면이 "응답 중"으로 남지 않고 다음 요청이 된다.
import { assert, F, noErrors, sleep, startEnv, waitFor } from './lib.mjs';

const busy = (s) => s.page.evaluate(() => !!document.querySelector('.dg-send-stop'));

function longScript(s, counter) {
  s.agent.script = async ({ write, say, signal }) => {
    say('오래 걸리는 작업을 합니다.');
    for (let i = 0; i < 60; i++) {
      if (signal?.aborted) break;
      try { await write('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'y' }); counter.n++; } catch (e) { if (signal?.aborted) break; throw e; }
      await new Promise((r) => setTimeout(r, 150));
    }
  };
}

async function clickStop(s) {
  const box = await s.page.evaluate(() => { const b = document.querySelector('.dg-send-stop'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  assert.ok(box, '멈추기 단추가 없다');
  await s.page.mouse.click(box.x, box.y);
}

export async function stopButton(env) {
  const s = await env.session();
  await s.openDocument(F('table-001.hwp'));
  const counter = { n: 0 };
  longScript(s, counter);
  const done = s.send('오래 걸리는 일');
  await waitFor(() => counter.n >= 3, 30_000, '쓰기가 시작되지 않았다');
  await clickStop(s);
  const t0 = Date.now();
  const t = await done;
  const stopMs = Date.now() - t0;
  assert.ok(stopMs < 8000, `멈추는 데 ${stopMs}ms`);
  await waitFor(async () => !(await busy(s)), 5000, '멈춘 뒤에도 화면이 응답 중이다');
  await s.alive('멈춘 뒤');
  const n = counter.n;
  await sleep(1200);
  assert.equal(counter.n, n, '멈춘 뒤에도 쓰기가 계속됐다');
  const para = await s.tool('get_text_range', { sectionIdx: 0, paraIdx: 0 });
  assert.equal(String(para.result.text).length, n, `문서의 y 수(${String(para.result.text).length})가 성공한 쓰기 수(${n})와 다르다`);
  // 멈춘 턴도 문서를 바꿨으면 지점이 남는다(되돌릴 수 있게)
  const nodes = await s.page.evaluate(() => window.__doogleRuntime.history.nodes().map((x) => x.kind));
  assert.ok(nodes.includes('agent'), `멈춘 턴의 지점이 없다: ${JSON.stringify(nodes)}`);
  // 다음 요청이 된다
  s.agent.script = async ({ write, say }) => { await write('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'Z' }); say('네.'); };
  const t2 = await s.send('하나 더');
  assert.equal(t2.error, null);
  noErrors(s, '멈추기');
  void t;
  await s.close();
}

export async function newChatWhileBusy(env) {
  const s = await env.session();
  await s.openDocument(F('table-001.hwp'));
  const counter = { n: 0 };
  longScript(s, counter);
  const done = s.send('오래 걸리는 일');
  await waitFor(() => counter.n >= 2, 30_000, '쓰기가 시작되지 않았다');
  await s.page.evaluate(() => document.querySelector('button[aria-label="새 대화"]').click());
  await done;
  await waitFor(async () => !(await busy(s)), 8000, '새 대화를 누른 뒤 응답이 멈추지 않았다');
  await waitFor(() => s.page.evaluate(() => document.querySelectorAll('.dg-turn').length === 0), 5000, '새 대화로 옮기지 않았다');
  s.agent.script = async ({ say }) => say('새 대화입니다.');
  const t2 = await s.send('안녕');
  assert.equal(t2.error, null);
  assert.ok(await s.page.evaluate(() => [...document.querySelectorAll('.dg-turn')].at(-1)?.textContent?.includes('새 대화입니다')));
  noErrors(s, '응답 도중 새 대화');
  await s.close();
}

export async function hubGone(env) {
  const s = await env.session();
  await s.openDocument(F('table-001.hwp'));
  s.agent.script = async ({ say, signal }) => { say('기다립니다.'); await new Promise((r) => signal.addEventListener('abort', r, { once: true })); };
  void s.send('기다림', { timeoutMs: 60_000 }).catch(() => {});
  await waitFor(() => busy(s), 10_000, '응답이 시작되지 않았다');
  await s.hub.close();
  // 다시 붙을 hub 가 없다 — 유예가 지나면 응답 중 표시가 풀리고 알림이 떠야 한다(영원히 "응답 중"이면 결함)
  try {
    await waitFor(async () => !(await busy(s)), 45_000, 'hub 가 사라진 뒤 45초가 지나도 화면이 응답 중이다');
  } finally {
    await s.alive('hub 사라진 뒤');
  }
  const notices = await s.page.evaluate(() => [...document.querySelectorAll('.dg-notice')].map((n) => n.textContent?.trim()));
  assert.ok(notices.length > 0, '연결이 끊겼다는 알림이 없다');
  // 문서 편집은 그대로 된다
  await s.page.mouse.click(700, 300);
  await s.page.keyboard.type('k');
  await s.alive('hub 없이 타자');
  await s.close();
}

export default async function test() {
  const env = await startEnv();
  const failures = [];
  const only = process.env.E2E_ONLY;
  try {
    for (const [name, fn] of [['멈추기 단추', stopButton], ['응답 도중 새 대화', newChatWhileBusy], ['hub 가 사라짐', hubGone]]) {
      if (only && !fn.name.includes(only)) continue;
      try { await fn(env); console.error(`  ok ${name}`); } catch (e) { failures.push(`${name}: ${e.message}`); console.error(`  FAIL ${name}`); }
    }
  } finally { await env.close(); }
  assert.equal(failures.length, 0, failures.join('\n'));
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS connection'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
