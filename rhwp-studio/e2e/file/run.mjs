// 파일 열기·저장·문서 탭·복구 영역 E2E 를 차례로 돌린다.
//
//   node rhwp-studio/e2e/file/run.mjs                 # 전부
//   node rhwp-studio/e2e/file/run.mjs tabs save       # 파일 이름에 그 낱말이 든 시험 파일만
//   E2E_ONLY="탭 전환" node rhwp-studio/e2e/file/run.mjs   # 시험 이름에 그 글이 든 것만
//
// 서버·브라우저는 한 번 띄워 같이 쓰고, 시험마다 새 편집기 화면(격리된 브라우저 컨텍스트)을 연다.
// 시험별 PASS/FAIL 을 찍고, 열기·저장 시간 기록은 screenshots/file/timings.json 에 남긴다. 하나라도 실패하면 종료 코드 1.
import { promises as fs, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser, startStudio } from '../lib/harness.mjs';
import { PORT, SHOTS } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const filters = process.argv.slice(2);
const only = process.env.E2E_ONLY ?? '';
const files = readdirSync(here).filter((f) => f.endsWith('.test.mjs')).sort()
  .filter((f) => filters.length === 0 || filters.some((x) => f.includes(x)));

const timings = [];
const results = [];
const studio = await startStudio({ port: PORT, log: (m) => console.log(m) });
let browser = null;
try {
  browser = await launchBrowser();
  for (const file of files) {
    const mod = await import(pathToFileURL(path.join(here, file)).href);
    for (const t of mod.tests ?? []) {
      if (only && !t.name.includes(only)) continue;
      const started = Date.now();
      process.stdout.write(`… ${file} › ${t.name}\n`);
      try {
        // 브라우저가 죽었으면(멈춘 화면 등) 새로 띄운다 — 다음 시험이 이어서 돈다
        if (!browser.connected) browser = await launchBrowser();
        await t.run({ browser, url: studio.url, timings, log: (...a) => console.log('   ', ...a) });
        results.push({ name: `${file} › ${t.name}`, ok: true, ms: Date.now() - started });
        process.stdout.write(`PASS ${file} › ${t.name} (${((Date.now() - started) / 1000).toFixed(1)}s)\n`);
      } catch (error) {
        results.push({ name: `${file} › ${t.name}`, ok: false, ms: Date.now() - started, error: String(error?.stack ?? error).slice(0, 2000) });
        process.stdout.write(`FAIL ${file} › ${t.name} (${((Date.now() - started) / 1000).toFixed(1)}s)\n    ${String(error?.stack ?? error).split('\n').slice(0, 6).join('\n    ')}\n`);
      }
    }
  }
} finally {
  await browser?.close().catch(() => {});
  await studio.stop();
}

await fs.mkdir(SHOTS, { recursive: true });
await fs.writeFile(path.join(SHOTS, 'timings.json'), JSON.stringify(timings, null, 2));
await fs.writeFile(path.join(SHOTS, 'results.json'), JSON.stringify(results, null, 2));
const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;
console.log(`\n파일 영역: PASS ${pass} / FAIL ${fail} (전체 ${results.length})`);
for (const r of results.filter((x) => !x.ok)) console.log(`  FAIL ${r.name}`);
process.exit(fail === 0 ? 0 : 1);
