// 에이전트 영역 E2E 전체 — 시험을 차례로 돌리고 시험별 PASS/FAIL 을 찍는다. 하나라도 실패하면 종료 코드 1.
//   node rhwp-studio/e2e/agent/run.mjs [이름…]      (예: tools tabs  ·  probes 는 기준선 탐침)
// 실제 모델 provider 는 부르지 않는다 — 대본 provider 만 쓴다.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const TESTS = ['tools', 'staging', 'checkpoints', 'snapshots', 'tabs', 'connection', 'attach', 'textbox', 'concurrent', 'perf', 'ask', 'cards', 'modes', 'cards-flow', 'sidebar-ui', 'fuzz'];
const PROBES = ['threads-and-reconnect', 'attachments', 'real-engine', 'nested-and-fill'];

const want = process.argv.slice(2);
const pick = (name) => want.length === 0 || want.includes(name);
const results = [];
for (const name of TESTS) {
  if (!pick(name)) continue;
  const started = Date.now();
  try {
    const mod = await import(pathToFileURL(path.join(here, `${name}.test.mjs`)).href);
    await mod.default();
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`PASS ${name} (${Math.round((Date.now() - started) / 1000)}s)`);
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - started });
    console.log(`FAIL ${name} (${Math.round((Date.now() - started) / 1000)}s)\n${String(error?.message ?? error).slice(0, 4000)}`);
  }
}
if (pick('probes')) {
  const { runProbes } = await import(pathToFileURL(path.join(here, 'probes.mjs')).href);
  for (const r of await runProbes(PROBES)) {
    results.push({ name: `probe:${r.name}`, ok: r.ok, ms: r.ms });
    console.log(`${r.ok ? 'PASS' : 'FAIL'} probe:${r.name} (${Math.round(r.ms / 1000)}s)`);
  }
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} PASS · ${failed.length} FAIL${failed.length ? ` — ${failed.map((r) => r.name).join(', ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
