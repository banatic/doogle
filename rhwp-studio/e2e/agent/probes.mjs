// 기준선 — doogle-agent/eval/probes 의 대본 탐침을 이 영역 포트(7725)의 감시 꺼진 서버에서 돌린다.
//   node rhwp-studio/e2e/agent/probes.mjs [이름…]
// 탐침은 DOOGLE_EVAL_STUDIO_URL 로 이 서버를 쓴다(ensureStudioServer 가 7700 에 감시 켠 서버를 띄우지 않게).
// 실제 모델 provider 를 부르는 eval/run.mjs 는 돌리지 않는다.
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startStudio } from '../lib/harness.mjs';
import { PORT, REPO } from './lib.mjs';

const AGENT = path.join(REPO, 'doogle-agent');
const ALL = [
  ['threads-and-reconnect', ['eval/probes/threads-and-reconnect.mjs']],
  ['attachments', ['eval/probes/attachments.mjs']],
  ['desk-files', ['eval/probes/desk-files.mjs']],
  ['real-engine', ['eval/probe.mjs', 'biz_plan.hwp', 'eval/probes/real-engine.mjs', 'full']],
  ['nested-and-fill', ['eval/probe.mjs', 'kps-ai.hwp', 'eval/probes/nested-and-fill.mjs', 'full']],
];

export async function runProbes(names = []) {
  const pick = names.length ? ALL.filter(([n]) => names.includes(n)) : ALL;
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'doogle-probes-'));
  const studio = await startStudio({ port: PORT });
  const results = [];
  try {
    for (const [name, args] of pick) {
      const started = Date.now();
      const extra = name === 'real-engine' || name === 'nested-and-fill' ? [] : ['--out', out];
      const code = await new Promise((resolve) => {
        const child = spawn(process.execPath, [...args, ...extra], {
          cwd: AGENT, env: { ...process.env, DOOGLE_EVAL_STUDIO_URL: studio.url }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        });
        let tail = '';
        const keep = (d) => { tail = (tail + String(d)).slice(-3000); };
        child.stdout.on('data', keep);
        child.stderr.on('data', keep);
        const timer = setTimeout(() => child.kill(), 10 * 60_000);
        child.on('exit', (c) => { clearTimeout(timer); resolve({ c, tail }); });
      });
      results.push({ name, ok: code.c === 0, ms: Date.now() - started, tail: code.c === 0 ? '' : code.tail });
      console.error(`  ${code.c === 0 ? 'PASS' : 'FAIL'} probe ${name} (${Math.round((Date.now() - started) / 1000)}s)`);
      if (code.c !== 0) console.error(code.tail.split('\n').filter((l) => !/^\s+at /.test(l)).slice(-25).join('\n'));
    }
  } finally {
    await studio.stop();
    await fs.rm(out, { recursive: true, force: true }).catch(() => {});
  }
  return results;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  const r = await runProbes(process.argv.slice(2));
  process.exit(r.every((x) => x.ok) ? 0 : 1);
}
