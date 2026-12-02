// 에이전트 되돌리기(문서 갈래) — 여러 턴 편집 → 중간 지점으로 "이 상태로" → 다시 편집(갈래) → 실행 취소 →
// 새로고침 뒤 복원 → 오래되어 스냅샷이 없는 지점(저장된 바이트로 되돌아가기).
import { assert, F, noErrors, sleep, startEnv, waitFor } from './lib.mjs';

/** n 번째(0부터) 턴 바닥의 "이 상태로" 를 누른다 */
async function goTurn(s, n) {
  const box = await s.page.evaluate((i) => {
    const t = document.querySelectorAll('.dg-turn')[i];
    const b = t?.querySelector('.dg-run-go');
    if (!b) return { err: `턴 ${i} 에 "이 상태로" 가 없습니다: ${t?.querySelector('.dg-run-foot, .dg-run-commit')?.textContent ?? t?.textContent?.slice(0, 80)}` };
    if (b.disabled) return { err: `턴 ${i} 의 "이 상태로" 가 꺼져 있습니다` };
    b.scrollIntoView({ block: 'center' });
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, n);
  if (box.err) throw new Error(box.err);
  await s.page.mouse.click(box.x, box.y);
}

const notices = (s) => s.page.evaluate(() => [...document.querySelectorAll('.dg-notice')].map((n) => n.textContent?.trim() ?? ''));
const nodes = (s) => s.page.evaluate(() => window.__doogleRuntime.history.nodes().map((n) => ({ id: n.id, parent: n.parentId, kind: n.kind, label: n.label, lost: !!n.lost, stored: !!n.stored })));

/** 한 턴: p0 앞에 글을 넣는다 */
function inserter(s) {
  s.agent.script = async ({ userText, write, say }) => {
    const m = /넣기:(\S+)/.exec(userText);
    await write('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: m[1] });
    say('넣었습니다.');
  };
}

async function first(s) { return (await s.docs()).find((d) => d.focused)?.first; }

export async function branchAndUndo(env) {
  const s = await env.session();
  await s.openDocument(F('table-001.hwp'));
  inserter(s);
  const origin = await s.snapshot();
  const states = [];
  for (const w of ['하나', '둘', '셋']) {
    const t = await s.send(`넣기:${w}`);
    assert.equal(t.error, null);
    states.push(await s.snapshot());
  }
  assert.equal(await first(s), '셋둘하나');
  // 1번 턴 상태로
  await goTurn(s, 0);
  await s.alive('이 상태로(1번 턴)');
  await waitFor(async () => (await first(s)) === '하나', 5000, '1번 턴 상태로 돌아가지 않았습니다');
  assert.equal((await s.snapshot()).text, states[0].text, '되돌아간 문서가 1번 턴 직후와 다르다');
  assert.ok((await notices(s)).some((n) => n.includes('상태로 되돌아갔습니다')), '되돌아갔다는 알림이 없다');
  // 갈래: 그 자리에서 새 요청
  await s.send('넣기:넷');
  assert.equal(await first(s), '넷하나');
  const ns = await nodes(s);
  const four = ns.find((n) => n.label === '넣기:넷');
  const one = ns.find((n) => n.label === '넣기:하나');
  assert.equal(four.parent, one.id, `새 갈래의 부모는 1번 턴 지점이어야 한다: ${JSON.stringify(ns)}`);
  // 3번 턴(다른 갈래 끝)으로
  await goTurn(s, 2);
  await waitFor(async () => (await first(s)) === '셋둘하나', 5000, '3번 턴 상태로 돌아가지 않았습니다');
  assert.equal((await s.snapshot()).text, states[2].text);
  // 사용자가 실행 취소 → 되돌아가기 전(넷하나)
  await s.page.evaluate(() => document.querySelector('#scroll-container canvas')?.scrollIntoView());
  await s.page.mouse.click(600, 400);
  await s.page.keyboard.down('Control'); await s.page.keyboard.press('z'); await s.page.keyboard.up('Control');
  await sleep(500);
  await s.alive('되돌아가기 뒤 Ctrl+Z');
  assert.equal(await first(s), '넷하나', '실행 취소로 되돌아가기 전 상태가 돌아와야 한다');
  // 처음 상태로 (갈래 판에서)
  await s.page.evaluate(() => document.querySelector('button[aria-label="문서 갈래"]').click());
  await sleep(300);
  const originId = (await nodes(s)).find((n) => n.kind === 'origin').id;
  await s.page.evaluate((id) => document.querySelector(`.dg-branch-row[data-id="${id}"]`).click(), originId);
  await waitFor(async () => (await s.snapshot()).text === origin.text, 5000, '처음 상태로 돌아가지 않았습니다');
  await s.page.keyboard.press('Escape');
  noErrors(s, '갈래·되돌리기');
  await s.close();
}

/** 새로고침 뒤 — 저장된 갈래를 불러와 지점으로 돌아간다 */
export async function afterReload(env) {
  const s = await env.session();
  await s.openDocument(F('table-001.hwp'));
  inserter(s);
  await s.send('넣기:가');
  const afterA = await s.snapshot();
  await s.send('넣기:나');
  await sleep(800); // 저장소(IndexedDB) 쓰기
  // 새로고침 → 같은 문서를 다시 연다(저장 안 한 상태라 원본으로 열린다)
  await s.page.reload({ waitUntil: 'domcontentloaded' });
  await s.page.waitForFunction(() => !!window.rhwpStudio?.plugins?.isLoaded?.('doogle'), { timeout: 60_000 });
  await waitFor(() => s.hub.studioConnected, 30_000, '다시 붙지 않았다');
  await s.openDocument(F('table-001.hwp'));
  let ns = [];
  try {
    await waitFor(async () => { ns = await nodes(s); return ns.some((n) => n.label === '넣기:가') && ns.some((n) => n.label === '넣기:나'); }, 8000, '갈래를 불러오지 못했다');
  } catch {
    const idb = await s.page.evaluate(async () => {
      const dbs = await indexedDB.databases?.() ?? [];
      return { dbs, key: window.__docHub?.focused?.wasm?.fileName, path: window.__docHub?.focused?.path, isNew: window.__docHub?.focused?.wasm?.isNewDocument };
    });
    assert.fail(`새로고침 뒤 불러온 갈래: ${JSON.stringify(ns)} · ${JSON.stringify(idb)}`);
  }
  // 갈래 판에서 "넣기:가" 로
  await s.page.evaluate(() => document.querySelector('button[aria-label="문서 갈래"]').click());
  await sleep(200);
  const id = ns.find((n) => n.label === '넣기:가').id;
  const before = (await notices(s)).length;
  const warns = [];
  s.page.on('console', (m) => { if (m.type() === 'warn' || m.type() === 'warning') warns.push(m.text().slice(0, 300)); });
  const row = await s.page.evaluate((x) => { const r = document.querySelector(`.dg-branch-row[data-id="${x}"]`); return r ? { disabled: r.disabled, text: r.textContent } : null; }, id);
  await s.page.evaluate((x) => document.querySelector(`.dg-branch-row[data-id="${x}"]`)?.click(), id);
  try {
    await waitFor(async () => (await first(s)) === '가', 8000, '새로고침 뒤 저장된 지점으로 돌아가지 않았습니다');
  } catch (e) {
    const w = await s.w('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '뒤' });
    assert.fail(`${e.message} · 실패 뒤 쓰기 ${JSON.stringify(w).slice(0, 300)} · 행 ${JSON.stringify(row)} · 지금 첫 줄 ${JSON.stringify(await first(s))} · 알림 ${JSON.stringify((await notices(s)).slice(before))} · 경고 ${JSON.stringify(warns)} · 갈래 ${JSON.stringify(await nodes(s))}`);
  }
  assert.equal((await s.snapshot()).text, afterA.text);
  await waitFor(async () => (await notices(s)).slice(before).some((n) => n.includes('상태로 되돌아갔습니다')), 3000, '새로고침 뒤 되돌아갔다는 알림이 없다');
  noErrors(s, '새로고침 뒤 복원');
  await s.close();
}

/** 스냅샷 상한(24)을 넘겨 오래된 지점이 메모리 스냅샷을 잃은 뒤 — 저장된 바이트로 돌아가고, 알림이 뜬다 */
export async function trimmedCheckpoint(env) {
  const s = await env.session();
  await s.openDocument(F('table-001.hwp'));
  inserter(s);
  await s.send('넣기:A0');
  const a0 = await s.snapshot();
  for (let i = 1; i <= 26; i++) await s.send(`넣기:A${i}`);
  await sleep(800);
  const before = (await notices(s)).length;
  await goTurn(s, 0);
  await s.alive('오래된 지점으로');
  await waitFor(async () => (await first(s)) === 'A0', 8000, '오래된 지점으로 돌아가지 않았습니다(누른 뒤 아무 일도 없음)');
  assert.equal((await s.snapshot()).text, a0.text);
  await waitFor(async () => (await notices(s)).slice(before).some((n) => n.includes('상태로 되돌아갔습니다')), 3000,
    `오래된 지점으로 돌아갔는데 알림이 없다: ${JSON.stringify((await notices(s)).slice(before))}`);
  noErrors(s, '오래된 지점');
  await s.close();
}

export default async function test() {
  const env = await startEnv();
  const failures = [];
  const only = process.env.E2E_ONLY;
  try {
    for (const [name, fn] of [['갈래·되돌리기·실행 취소', branchAndUndo], ['새로고침 뒤 복원', afterReload], ['오래된 지점(저장 바이트)', trimmedCheckpoint]]) {
      if (only && !fn.name.includes(only)) continue;
      try { await fn(env); console.error(`  ok ${name}`); } catch (e) { failures.push(`${name}: ${e.message}`); console.error(`  FAIL ${name}`); }
    }
  } finally { await env.close(); }
  assert.equal(failures.length, 0, failures.join('\n'));
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS checkpoints'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
