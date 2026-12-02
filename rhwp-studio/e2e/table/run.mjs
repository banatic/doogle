// 표 영역 E2E 전체 실행 — node rhwp-studio/e2e/table/run.mjs [이름 거르개(정규식)]
//
// 서버(7723)·브라우저를 한 번 띄우고, *.test.mjs 의 시험을 차례로 돌린다(시험마다 새 화면).
// 시험별 PASS/FAIL 을 찍고, 하나라도 실패하면 종료 코드 1.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startEnv, runOne } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const filter = process.argv[2] ? new RegExp(process.argv[2]) : null;

const files = (await fs.readdir(here)).filter((f) => f.endsWith('.test.mjs')).sort();
const all = [];
for (const f of files) {
  const mod = await import(pathToFileURL(path.join(here, f)).href);
  for (const t of mod.tests ?? []) all.push({ ...t, name: `${f.replace('.test.mjs', '')}/${t.name}` });
}
const picked = filter ? all.filter((t) => filter.test(t.name)) : all;
console.log(`표 E2E: 시험 ${picked.length}개 (전체 ${all.length})`);

const env = await startEnv();
const results = [];
try {
  for (const t of picked) results.push(await runOne(env, t, { timeoutMs: t.timeoutMs ?? 180_000 }));
} finally {
  await env.stop();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n결과: PASS ${results.length - failed.length} / FAIL ${failed.length}`);
for (const f of failed) console.log(`  FAIL ${f.name}: ${f.error.split('\n')[0]}`);
process.exit(failed.length ? 1 : 0);
