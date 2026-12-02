// 그림 영역 E2E 전체 실행 — 시험 파일(*.test.mjs)을 차례로 돌리고 시험별 PASS/FAIL 을 찍는다.
//
//   node rhwp-studio/e2e/picture/run.mjs              # 전체
//   node rhwp-studio/e2e/picture/run.mjs 끌기 속성    # 이름에 이 낱말이 든 시험만
//
// 서버·브라우저는 한 번 띄워 나눠 쓰고, 시험마다 새 편집기 화면(격리된 브라우저 컨텍스트)을 연다.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SHOTS, ensureFixtures, setup } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const filters = process.argv.slice(2);

const files = (await fs.readdir(here)).filter((f) => f.endsWith('.test.mjs')).sort();
const tests = [];
for (const f of files) {
  const mod = await import(pathToFileURL(path.join(here, f)).href);
  for (const t of mod.default ?? []) tests.push({ ...t, file: f });
}
const selected = filters.length ? tests.filter((t) => filters.some((w) => t.name.includes(w) || t.file.includes(w))) : tests;

const env = await setup();
const results = [];
try {
  const fx = await ensureFixtures(env.browser);
  for (const t of selected) {
    const started = Date.now();
    let ed = null;
    try {
      ed = await env.open(t.opts?.open ?? {});
      const shot = (name) => ed.screenshot(path.join(SHOTS, `${t.name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}-${name}.png`));
      await Promise.race([
        t.run({ env, ed, fx, shot }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('시험 시간 초과(240초)')), t.opts?.timeoutMs ?? 240_000)),
      ]);
      results.push({ name: t.name, ok: true, ms: Date.now() - started });
      console.log(`PASS  ${t.name}  (${Date.now() - started}ms)`);
    } catch (e) {
      results.push({ name: t.name, ok: false, ms: Date.now() - started, err: e });
      console.log(`FAIL  ${t.name}  (${Date.now() - started}ms)\n      ${String(e?.stack ?? e).split('\n').slice(0, 14).join('\n      ')}`);
      try { await ed?.screenshot(path.join(SHOTS, `FAIL-${t.name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.png`)); } catch { /* 화면이 멈췄으면 못 찍는다 */ }
    } finally {
      await ed?.close();
    }
  }
} finally {
  await env.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n그림 영역: ${results.length - failed.length} PASS / ${failed.length} FAIL (전체 ${results.length})`);
for (const f of failed) console.log(`  FAIL ${f.name}`);
process.exit(failed.length ? 1 : 0);
