// 모든 영역의 E2E 를 차례로 돌린다 — 영역마다 `<영역>/run.mjs` 를 자식 프로세스로 실행하고 결과를 모은다.
//
//   node rhwp-studio/e2e/run-all.mjs                 # 전부
//   node rhwp-studio/e2e/run-all.mjs picture table   # 고른 영역만
//
// 영역 하나가 실패해도 나머지를 계속 돌린다. 하나라도 실패하면 종료 코드 1.
// 영역별 출력은 `screenshots/_logs/<영역>.log` 에 남는다(git 이 무시한다).
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const logDir = path.join(here, 'screenshots', '_logs');
mkdirSync(logDir, { recursive: true });

const all = readdirSync(here, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(path.join(here, d.name, 'run.mjs')))
  .map((d) => d.name)
  .sort();
const wanted = process.argv.slice(2);
const areas = wanted.length > 0 ? wanted : all;
const TIMEOUT_MS = Number(process.env.E2E_AREA_TIMEOUT_MS ?? 45 * 60_000);

function runArea(area) {
  return new Promise((resolve) => {
    const script = path.join(here, area, 'run.mjs');
    if (!existsSync(script)) return resolve({ area, code: -1, ms: 0, note: 'run.mjs 없음' });
    const started = Date.now();
    const log = createWriteStream(path.join(logDir, `${area}.log`));
    const child = spawn(process.execPath, [script], { cwd: path.resolve(here, '..', '..'), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let tail = '';
    const keep = (d) => { log.write(d); tail = (tail + String(d)).slice(-3000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => { child.kill(); }, TIMEOUT_MS);
    child.on('exit', (code) => {
      clearTimeout(timer);
      log.end();
      resolve({ area, code: code ?? -2, ms: Date.now() - started, tail });
    });
  });
}

const results = [];
for (const area of areas) {
  process.stdout.write(`\n=== ${area} ===\n`);
  const r = await runArea(area);
  results.push(r);
  const lines = (r.tail ?? '').trimEnd().split('\n');
  process.stdout.write(`${lines.slice(-12).join('\n')}\n`);
  process.stdout.write(`--- ${area}: ${r.code === 0 ? 'PASS' : `FAIL(${r.note ?? r.code})`} ${(r.ms / 1000).toFixed(0)}s\n`);
}

process.stdout.write('\n영역별 결과\n');
for (const r of results) process.stdout.write(`  ${r.code === 0 ? 'PASS' : 'FAIL'}  ${r.area}  ${(r.ms / 1000).toFixed(0)}s\n`);
process.exit(results.every((r) => r.code === 0) ? 0 : 1);
