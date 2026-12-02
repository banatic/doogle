// 특별한 편집 상태에서 — 머리말 편집 · 각주 편집 · 표 칸 블록(F5) · 그림 선택 · 한글 조합 중 —
// 에이전트 쓰기 · 지점 되돌리기("이 상태로") · Ctrl+Z 를 일으킨다. 문서가 깨지지 않고, 지점이 사라지지 않으며,
// 상태를 나온 뒤 같은 지점으로 정확히 돌아갈 수 있어야 한다.
import { assert, F, sleep, startEnv, waitFor } from './lib.mjs';
import { PNG } from './tools.test.mjs';

const cursorState = (s) => s.page.evaluate(() => {
  const c = window.__docHub?.focused?.engine?.inputHandler?.cursor;
  return c ? { hf: c.isInHeaderFooter(), fn: c.isInFootnote(), cells: c.isInCellSelectionMode(), pic: c.isInPictureObjectSelection() } : null;
});
const nodes = (s) => s.page.evaluate(() => window.__doogleRuntime.history.nodes().map((n) => ({ id: n.id, kind: n.kind, label: n.label, lost: !!n.lost })));
const notices = (s) => s.page.evaluate(() => [...document.querySelectorAll('.dg-notice')].map((n) => n.textContent?.trim() ?? ''));
const runCmd = (s, id) => s.page.evaluate((c) => window.rhwpStudio.automation.execute(c, {}, { allowDialog: true }), id);

async function focusBody(s) {
  const box = await s.page.evaluate(() => { const c = document.querySelector('#scroll-container canvas.document-page-canvas'); const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 420) }; });
  await s.page.mouse.click(box.x, box.y);
  await sleep(150);
}
async function ctrl(s, key) { await s.page.keyboard.down('Control'); await s.page.keyboard.press(key); await s.page.keyboard.up('Control'); await sleep(250); }

async function checkoutFromPanel(s, id) {
  await s.page.evaluate(() => { const b = document.querySelector('button[aria-label="문서 갈래"]'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); });
  await sleep(250);
  await s.page.evaluate((x) => document.querySelector(`.dg-branch-row[data-id="${x}"]`)?.click(), id);
  await sleep(700);
  await s.page.evaluate(() => { const b = document.querySelector('button[aria-label="문서 갈래"]'); if (b.getAttribute('aria-expanded') === 'true') b.click(); });
  await sleep(150);
}

/** 문서 열기 + 두 턴(지점 둘). 첫 턴 상태 지문을 돌려준다 */
async function prepare(env, doc) {
  const s = await env.session();
  await s.openDocument(F(doc));
  s.agent.script = async ({ userText, write, say }) => {
    await write('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: userText.replace('넣기:', '') });
    say('네.');
  };
  await s.send('넣기:하나');
  const one = await s.snapshot();
  await s.send('넣기:둘');
  const oneId = (await nodes(s)).find((n) => n.label === '넣기:하나').id;
  return { s, one, oneId };
}

const MODES = [
  { name: '머리말 새로 만들기', doc: 'table-001.hwp', enter: async (s) => { await focusBody(s); await runCmd(s, 'page:header-create'); await sleep(500); await s.page.keyboard.type('HDR'); await sleep(300); }, check: (st) => st.hf },
  { name: '머리말 편집', doc: 'biz_plan.hwp', enter: async (s) => { await focusBody(s); await runCmd(s, 'page:header-create'); await sleep(500); }, check: (st) => st.hf },
  { name: '각주 편집', doc: 'footnote-01.hwp', enter: async (s) => { await focusBody(s); await runCmd(s, 'insert:footnote'); await sleep(500); }, check: (st) => st.fn },
  { name: '표 칸 블록(F5)', doc: 'table-001.hwp', enter: async (s) => {
    const box = await s.page.evaluate(() => { const rt = window.__doogleRuntime; void rt; const c = document.querySelector('#scroll-container canvas.document-page-canvas'); const r = c.getBoundingClientRect(); return { x: r.x + r.width * 0.3, y: r.y + 260 }; });
    await s.page.mouse.click(box.x, box.y); await sleep(200); await s.page.keyboard.press('F5'); await sleep(300); await s.page.keyboard.press('F5'); await sleep(300);
  }, check: (st) => st.cells },
  { name: '그림 선택', doc: 'table-001.hwp', enter: async (s) => {
    const r = await s.w('insert_image', { sectionIdx: 0, paraIdx: 2, charOffset: 0, imageBase64: PNG, extension: 'png', widthMm: 40 });
    assert.ok(r.ok, JSON.stringify(r.error));
    // 그림 자리를 눌러 고른다
    await sleep(500);
    const box = await s.page.evaluate(() => {
      const d = window.__wasm.doc ?? window.__wasm;
      const ctrl = JSON.parse(d.getPageControlLayout(0)).controls.find((o) => o.type === 'image');
      const info = JSON.parse(d.getPageInfo(0));
      const c = document.querySelector('#scroll-container canvas.document-page-canvas'); const r = c.getBoundingClientRect();
      const k = r.width / info.width;
      return { x: r.x + (ctrl.x + ctrl.w / 2) * k, y: r.y + (ctrl.y + ctrl.h / 2) * k };
    });
    await s.page.mouse.click(box.x, box.y); await sleep(300);
    if (!(await cursorState(s))?.pic) {
      const dbg = await s.page.evaluate((b) => { const el = document.elementFromPoint(b.x, b.y); return `${el?.tagName}.${el?.className}`; }, box);
      console.error(`    (그림 선택 첫 클릭 실패 — ${JSON.stringify(box)} 위 요소 ${dbg}) 다시 누른다`);
      await sleep(1500);
      await s.page.mouse.click(box.x, box.y); await sleep(300);
      if (!(await cursorState(s))?.pic) {
        const st = await s.page.evaluate(() => { const c = window.__docHub.focused.engine.inputHandler.cursor; return { pos: c.getPosition(), cells: c.isInCellSelectionMode(), active: document.activeElement?.className }; });
        console.error(`    (다시 눌러도 안 됨: ${JSON.stringify(st)})`);
      }
    }
  }, check: (st) => st.pic },
  { name: '한글 조합 중', doc: 'table-001.hwp', enter: async (s) => {
    await focusBody(s);
    await ctrl(s, 'End');
    const cdp = await s.page.target().createCDPSession();
    await cdp.send('Input.imeSetComposition', { text: 'ㄱ', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.imeSetComposition', { text: '가', selectionStart: 1, selectionEnd: 1 });
    s.__cdp = cdp;
  }, check: () => true, noType: true, leave: async (s) => { await s.__cdp.send('Input.insertText', { text: '가' }); await sleep(300); } },
];

async function runMode(env, m) {
  const { s, one, oneId } = await prepare(env, m.doc);
  const problems = [];
  try {
    await m.enter(s);
    const st = await cursorState(s);
    if (!m.check(st)) problems.push(`상태에 들어가지 못했다: ${JSON.stringify(st)}`);
    // a) 에이전트 쓰기
    const w = await s.w('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: 'AG' });
    await s.alive(`${m.name} 에이전트 쓰기`);
    if (!w.ok && !['DOCUMENT_RELEASED', 'EDITOR_BUSY', 'INVALID_STATE'].includes(w.error?.code)) problems.push(`에이전트 쓰기가 깔끔하게 끝나지 않았다: ${JSON.stringify(w.error)}`);
    // b) 지점 되돌리기
    const before = (await notices(s)).length;
    await checkoutFromPanel(s, oneId);
    await s.alive(`${m.name} 이 상태로`);
    const after = await s.snapshot();
    const fresh = (await notices(s)).slice(before);
    const restored = after.text === one.text;
    console.error(`    ${m.name}: 쓰기 ${w.ok ? 'ok' : w.error?.code} · 되돌리기 ${restored ? '됨' : `안 됨(${fresh.join(' / ').slice(0, 120)})`} · 상태 ${JSON.stringify(st)}`);
    if (!restored && !fresh.some((n) => /되돌|되돌아/.test(n))) problems.push(`되돌리기가 되지도, 이유를 알리지도 않았다: ${JSON.stringify(fresh)}`);
    if ((await nodes(s)).find((n) => n.id === oneId)?.lost) problems.push('지점이 사라졌다(lost)');
    // b') 되돌린 그 상태 그대로 타자 — 상태가 가리키던 것(새로 만든 머리말 등)이 되돌린 문서에 없을 수 있다
    if (!m.noType) {
      await s.page.keyboard.type('kk');
      await sleep(300);
      await s.alive(`${m.name} 되돌린 뒤 타자`);
      const e1 = s.takeErrors().filter((e) => !/favicon/.test(e));
      if (e1.length) problems.push(`되돌린 뒤 타자에서 콘솔 오류: ${e1.join(' | ').slice(0, 800)}`);
    }
    // c) Ctrl+Z
    await ctrl(s, 'z');
    await s.alive(`${m.name} Ctrl+Z`);
    // 상태에서 나와 다시 되돌리면 정확히 그 지점
    if (m.leave) await m.leave(s);
    await s.page.keyboard.press('Escape'); await sleep(200);
    await s.page.keyboard.press('Escape'); await sleep(200);
    await runCmd(s, 'page:headerfooter-close').catch(() => {});
    await sleep(300);
    await checkoutFromPanel(s, oneId);
    const back = await s.snapshot();
    if (back.text !== one.text) problems.push(`상태를 나온 뒤 지점으로 돌아갔는데 문서가 다르다\n${back.text.split('\n').slice(0, 6).join(' / ')}\n기대 ${one.text.split('\n').slice(0, 6).join(' / ')}`);
    const errs = s.takeErrors().filter((e) => !/favicon/.test(e));
    if (errs.length) problems.push(`콘솔 오류: ${errs.join(' | ').slice(0, 800)}`);
    // 문서 편집이 계속 된다
    const w2 = await s.w('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '끝' });
    if (!w2.ok) problems.push(`마지막 쓰기 실패(편집이 잠겼나): ${JSON.stringify(w2.error)}`);
  } finally { await s.close(); }
  return problems;
}

export default async function test() {
  const env = await startEnv();
  const failures = [];
  const only = process.env.E2E_ONLY;
  try {
    for (const m of MODES) {
      if (only && !m.name.includes(only)) continue;
      try {
        const p = await runMode(env, m);
        if (p.length) { failures.push(`${m.name}:\n  ${p.join('\n  ')}`); console.error(`  FAIL ${m.name}`); } else console.error(`  ok ${m.name}`);
      } catch (e) { failures.push(`${m.name}: ${e.stack ?? e.message}`); console.error(`  FAIL ${m.name}`); }
    }
  } finally { await env.close(); }
  assert.equal(failures.length, 0, failures.join('\n'));
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS modes'), (e) => { console.error(e.message); process.exit(1); });
}
void waitFor;
