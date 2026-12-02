// 긴 문서에서 도구 시간 — 쓰기 한 번(쪽 시작 다시 모으기 포함)·전체 읽기·턴 끝 지점(HWP 내보내기)이 화면을 오래 붙잡지 않는가.
// 기준(경합 없는 기계 기준 넉넉히): 쓰기 3초, 읽기 6초, 턴 끝 지점 포함 한 턴 8초. 넘으면 실패로 기록한다.
import { assert, F, noErrors, startEnv, timed } from './lib.mjs';

const DOCS = ['kps-ai.hwp', '2022년 국립국어원 업무계획.hwp', 'biz_plan.hwp'];
const LIMIT = { write: 3000, read: 6000, turn: 8000 };

export default async function test() {
  const env = await startEnv();
  const report = [];
  const failures = [];
  try {
    for (const doc of DOCS) {
      const s = await env.session();
      await s.openDocument(F(doc));
      const info = (await s.tool('get_document_info')).result;
      const read = await timed(() => s.tool('get_structure', { text: 'full', maxParagraphs: 2000 }));
      const pages = await timed(() => s.tool('get_structure', { pages: [Math.max(0, info.pageCount - 2), info.pageCount - 1] }));
      if (!pages.r.ok) failures.push(`${doc}: 끝 쪽 읽기 실패 ${JSON.stringify(pages.r.error)}`);
      const writes = [];
      for (let i = 0; i < 3; i++) {
        const w = await timed(() => s.w('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '가' }));
        if (!w.r.ok) failures.push(`${doc}: 쓰기 실패 ${JSON.stringify(w.r.error)}`);
        writes.push(w.ms);
      }
      s.agent.script = async ({ write, say }) => { await write('insert_text', { sectionIdx: 0, paraIdx: 0, charOffset: 0, text: '나' }); say('네.'); };
      const turn = await timed(() => s.send('한 글자'));
      const aliveMs = await s.alive(`${doc} 턴 뒤`);
      const row = { doc, pages: info.pageCount, read: read.ms, pageRead: pages.ms, writes, turn: turn.ms, aliveMs };
      report.push(row);
      if (read.ms > LIMIT.read) failures.push(`${doc}: 전체 읽기 ${read.ms}ms`);
      if (Math.max(...writes) > LIMIT.write) failures.push(`${doc}: 쓰기 ${Math.max(...writes)}ms`);
      if (turn.ms > LIMIT.turn) failures.push(`${doc}: 한 턴 ${turn.ms}ms`);
      noErrors(s, doc);
      await s.close();
    }
  } finally { await env.close(); }
  console.error(`  ${JSON.stringify(report)}`);
  assert.equal(failures.length, 0, failures.join('\n'));
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  test().then(() => console.log('PASS perf'), (e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
