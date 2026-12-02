#!/usr/bin/env node
// 엔진 단위 시험을 돌리고, 알려진 실패 목록에 없는 실패가 있을 때만 실패로 끝낸다.
//
//   node scripts/doogle/engine-tests.mjs [-- cargo test 에 더 줄 인자]
//   node scripts/doogle/engine-tests.mjs --from-log <cargo test 출력 파일>   (다시 돌리지 않고 판정만)
//
// 이 fork 는 upstream 견본 파일을 지웠기 때문에 그 파일을 여는 시험 110개가 늘 실패한다
// (.github/doogle-engine-known-failures.txt). 그대로 `cargo test` 의 종료 코드를 쓰면 CI 가 늘 빨갛다.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KNOWN = path.join(root, '.github', 'doogle-engine-known-failures.txt');

export function parseKnown(text) {
  return new Set(text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
}

/** cargo test 출력에서 시험별 결과를 읽는다. */
export function parseResults(output) {
  const failed = new Set();
  const passed = new Set();
  let summary = null;
  // 시험 출력이 결과 줄 사이에 끼어들 수 있어 줄 처음이 아니어도 읽는다.
  const line = /\btest ([\w:<>, -]+?) \.\.\. (ok|FAILED|ignored)\b/g;
  for (const m of output.matchAll(line)) {
    if (m[2] === 'FAILED') failed.add(m[1]);
    else if (m[2] === 'ok') passed.add(m[1]);
  }
  // 끼어든 출력 때문에 결과 줄을 놓쳤을 때를 대비해 끝의 failures: 목록도 읽는다.
  const tail = output.split(/^failures:\s*$/m).pop() ?? '';
  for (const m of tail.matchAll(/^ {4}([\w:<>, -]+)$/gm)) failed.add(m[1]);
  const s = /test result: (\w+)\. (\d+) passed; (\d+) failed; (\d+) ignored/.exec(output);
  if (s) summary = { status: s[1], passed: +s[2], failed: +s[3], ignored: +s[4] };
  return { failed, passed, summary };
}

export function judge(output, known) {
  const { failed, passed, summary } = parseResults(output);
  const fresh = [...failed].filter((n) => !known.has(n)).sort();
  const fixed = [...known].filter((n) => passed.has(n)).sort();
  const problems = [];
  if (!summary) problems.push('시험 결과 요약(test result:)이 없습니다 — 컴파일이 실패했거나 시험 실행이 중단됐습니다.');
  else if (summary.failed !== failed.size) problems.push(`요약의 실패 수(${summary.failed})와 읽어 낸 실패 수(${failed.size})가 다릅니다.`);
  if (fresh.length) problems.push(`알려진 목록에 없는 실패 ${fresh.length}개`);
  return { ok: problems.length === 0, fresh, fixed, summary, problems };
}

function report(verdict) {
  const { summary, fresh, fixed, problems } = verdict;
  if (summary) console.log(`\n[engine-tests] 통과 ${summary.passed} · 실패 ${summary.failed} · 무시 ${summary.ignored}`);
  for (const n of fixed) console.log(`::warning::알려진 실패가 통과했습니다 — 목록에서 지우세요: ${n}`);
  for (const n of fresh) console.log(`::error::새 실패: ${n}`);
  for (const p of problems) console.log(`[engine-tests] ${p}`);
  console.log(verdict.ok ? '[engine-tests] 새 실패 없음' : '[engine-tests] 실패');
}

async function main() {
  const args = process.argv.slice(2);
  const known = parseKnown(readFileSync(KNOWN, 'utf8'));
  const from = args.indexOf('--from-log');
  if (from >= 0) {
    const verdict = judge(readFileSync(args[from + 1], 'utf8'), known);
    report(verdict);
    process.exit(verdict.ok ? 0 : 1);
  }
  const extra = args[0] === '--' ? args.slice(1) : args;
  const cargo = ['test', '-p', 'rhwp', '--lib', '--no-fail-fast', '--locked', ...extra];
  console.log(`[engine-tests] cargo ${cargo.join(' ')}`);
  const child = spawn('cargo', cargo, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const take = (stream, sink) => stream.on('data', (chunk) => { output += chunk; sink.write(chunk); });
  take(child.stdout, process.stdout);
  take(child.stderr, process.stderr);
  const code = await new Promise((resolve) => child.on('close', resolve));
  const verdict = judge(output, known);
  report(verdict);
  // 시험이 하나도 실패하지 않았는데 cargo 가 실패했다면(링크 오류 등) 그것도 실패다.
  if (verdict.ok && code !== 0 && verdict.summary?.failed === 0) {
    console.log(`[engine-tests] cargo 가 ${code} 로 끝났습니다.`);
    process.exit(1);
  }
  process.exit(verdict.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
