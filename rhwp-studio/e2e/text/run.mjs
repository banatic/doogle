// 글 편집·서식 영역 E2E — 시험 파일을 차례로 돌리고 시험별 PASS/FAIL 을 찍는다.
//   node rhwp-studio/e2e/text/run.mjs [파일이름 일부] [--grep 시험이름 일부]
// 하나라도 실패하면 종료 코드 1.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withStudio } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const gi = args.indexOf('--grep');
const grep = gi >= 0 ? args[gi + 1] : null;
const fileFilter = args.filter((a, i) => a !== '--grep' && (gi < 0 || i !== gi + 1))[0] ?? null;

const files = (await fs.readdir(here)).filter((f) => f.endsWith('.test.mjs') && (!fileFilter || f.includes(fileFilter))).sort();
const results = [];
await withStudio(async (ctx) => {
  for (const f of files) {
    const mod = await import(pathToFileURL(path.join(here, f)).href);
    for (const t of mod.default) {
      if (grep && !t.name.includes(grep)) continue;
      const started = Date.now();
      try {
        await t.run(ctx);
        results.push({ f, name: t.name, ok: true, ms: Date.now() - started });
        console.log(`PASS ${f} :: ${t.name} (${Date.now() - started}ms)`);
      } catch (e) {
        results.push({ f, name: t.name, ok: false, ms: Date.now() - started, err: String(e?.stack ?? e) });
        console.log(`FAIL ${f} :: ${t.name} (${Date.now() - started}ms)\n    ${String(e?.message ?? e).split('\n').join('\n    ')}`);
      }
    }
  }
});
const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;
console.log(`\n${pass} PASS / ${fail} FAIL (전체 ${results.length})`);
process.exit(fail ? 1 : 0);
