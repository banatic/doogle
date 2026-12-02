// 엔진 스냅샷 저장소는 하나(상한 100)를 studio 실행 취소(예산 98)와 에이전트(문서 갈래 지점·undo 지점)가 나눠 쓴다.
// 에이전트 편집을 많이 한 뒤에도 (1) 사용자의 실행 취소가 끝까지 오류 없이 되고 (2) "처음 상태" 로 돌아갈 수 있어야 한다.
import { assert, F, noErrors, sleep, startEnv, waitFor } from './lib.mjs';

const TURNS = 3;
const WRITES = 36;

/** 대화 턴(지점) 사이에 쓰기를 많이 한다 — 쓰기는 hub 를 거친 외부 호출(편집 표시 애니메이션 없이 빠르다) */
async function heavy(env) {
  const s = await env.session();
  await s.openDocument(F('table-001.hwp'));
  const origin = await s.snapshot();
  // 에이전트가 스냅샷을 쥐기 전에는 실행 취소 예산을 줄이지 않는다(읽기만 했다)
  const reserve = () => s.page.evaluate(() => Number(window.__docHub.focused.wasm.snapshotReserve) || 0);
  assert.equal(await reserve(), 0, '에이전트를 쓰기 전인데 실행 취소 예산이 줄었다');
  s.agent.script = async ({ write, say }) => { await write('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'x' }); say('네.'); };
  for (let t = 0; t < TURNS; t++) {
    const turn = await s.send(`고치기 ${t}`);
    assert.equal(turn.error, null, JSON.stringify(turn.error));
    for (let i = 0; i < WRITES; i++) {
      const r = await s.w('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'x' });
      assert.ok(r.ok, JSON.stringify(r.error));
    }
  }
  await waitFor(() => s.page.evaluate(() => !document.querySelector('.dg-send-stop')), 30_000, '사이드바가 응답 중으로 남았다');
  const r = await reserve();
  assert.ok(r >= 5 && r <= 40, `에이전트가 지점·undo 스냅샷을 쥔 뒤 예약 몫이 이상하다: ${r}`);
  return { s, origin };
}

export async function undoAllTheWay(env) {
  const { s, origin } = await heavy(env);
  const first = async () => (await s.docs()).find((d) => d.focused)?.first ?? '';
  assert.equal((await first()).length, 40);
  await s.page.mouse.click(700, 450);
  await sleep(200);
  for (let i = 0; i < TURNS * (WRITES + 1) + 5; i++) {
    await s.page.keyboard.down('Control'); await s.page.keyboard.press('z'); await s.page.keyboard.up('Control');
    if (i % 20 === 0) await s.alive(`실행 취소 ${i}`);
  }
  await sleep(600);
  await s.alive('실행 취소 끝');
  const errs = s.takeErrors();
  assert.deepEqual(errs, [], `실행 취소 중 콘솔 오류: ${errs.join(' | ').slice(0, 1200)}`);
  const para = await s.tool('get_text_range', { sectionIdx: 0, paraIdx: 0 });
  const xs = (String(para.result?.text ?? '').match(/x/g) ?? []).length;
  const total = TURNS * (WRITES + 1);
  // 실행 취소 예산(상한 100 − 여유 2 − 에이전트 몫)만큼은 되돌아가야 한다 — 그 밖으로 밀려난 오래된 쓰기만 남는다
  assert.ok(total - xs >= 55, `실행 취소가 ${total - xs}번만 되돌렸다(남은 x ${xs}/${total})`);
  // 보이는 알림만 — 편집 막힘 띠(.dg-edit-blocked, role=alert)는 늘 DOM 에 있고 막혔을 때만 보인다
  const notices = await s.page.evaluate(() => [...document.querySelectorAll('.dg-notice-error, .toast-error, [role="alert"]')]
    .filter((n) => !n.hidden && n.getClientRects().length > 0 && getComputedStyle(n).display !== 'none' && getComputedStyle(n).visibility !== 'hidden')
    .map((n) => n.textContent?.trim()));
  const blocked = await s.page.evaluate(() => { const b = document.querySelector('.dg-edit-blocked'); return !!b && !b.hidden && getComputedStyle(b).display !== 'none'; });
  assert.ok(!blocked, '실행 취소 뒤 편집이 막혔다(편집 막힘 띠)');
  assert.ok(!notices.some((n) => /편집.*잠|복구|실패/.test(n ?? '')), `실행 취소 뒤 오류 알림: ${JSON.stringify(notices)}`);
  // 편집이 여전히 된다
  const w = await s.w('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '끝' });
  assert.ok(w.ok, `실행 취소 뒤 쓰기 실패: ${JSON.stringify(w.error)}`);
  void origin;
  await s.close();
}

export async function originAfterHeavy(env) {
  const { s, origin } = await heavy(env);
  await s.page.evaluate(() => document.querySelector('button[aria-label="문서 갈래"]').click());
  await sleep(300);
  const ns = await s.page.evaluate(() => window.__doogleRuntime.history.nodes());
  const root = ns.find((n) => n.kind === 'origin');
  assert.ok(root && !root.lost, `처음 상태 지점: ${JSON.stringify(root)}`);
  const warns = [];
  s.page.on('console', (m) => { if (m.type() !== 'log' && m.type() !== 'debug' && m.type() !== 'info') warns.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
  const row = await s.page.evaluate((id) => { const r = document.querySelector(`.dg-branch-row[data-id="${id}"]`); return r ? { disabled: r.disabled, text: r.textContent } : null; }, root.id);
  await s.page.evaluate((id) => document.querySelector(`.dg-branch-row[data-id="${id}"]`).click(), root.id);
  try {
    await waitFor(async () => (await s.snapshot()).text === origin.text, 10_000, '처음 상태로 돌아가지 않았다');
  } catch (e) {
    const notices = await s.page.evaluate(() => [...document.querySelectorAll('.dg-notice')].map((n) => n.textContent?.trim()));
    assert.fail(`${e.message} · 행 ${JSON.stringify(row)} · 알림 ${JSON.stringify(notices.slice(-3))} · 콘솔 ${JSON.stringify(warns)} · 오류 ${JSON.stringify(s.takeErrors())}`);
  }
  noErrors(s, '많이 고친 뒤 처음 상태');
  // 처음 상태 → Ctrl+Z → 마지막 상태로 돌아온다
  await s.page.mouse.click(700, 450);
  await s.page.keyboard.down('Control'); await s.page.keyboard.press('z'); await s.page.keyboard.up('Control');
  await sleep(500);
  const first = (await s.docs()).find((d) => d.focused)?.first ?? '';
  assert.ok(/^x{20}/.test(first), `처음 상태로 간 뒤 실행 취소가 마지막 상태로 돌아오지 않았다: ${JSON.stringify(first)}`);
  noErrors(s, '처음 상태 뒤 실행 취소');
  await s.close();
}

export default async function test() {
  const env = await startEnv();
  const failures = [];
  const only = process.env.E2E_ONLY;
  try {
    for (const [name, fn] of [['많이 고친 뒤 실행 취소 끝까지', undoAllTheWay], ['많이 고친 뒤 처음 상태로', originAfterHeavy]]) {
      if (only && !fn.name.includes(only)) continue;
      try { await fn(env); console.error(`  ok ${name}`); } catch (e) { failures.push(`${name}: ${e.message}`); console.error(`  FAIL ${name}`); }
    }
  } finally { await env.close(); }
  assert.equal(failures.length, 0, failures.join('\n'));
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS snapshots'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
