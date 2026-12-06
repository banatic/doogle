// 도형 전수 영역 E2E 전체 실행 (포트 7729, E2E_PORT 로 바꿀 수 있다).
//
//   node rhwp-studio/e2e/shapes2/run.mjs             # 전체
//   node rhwp-studio/e2e/shapes2/run.mjs 다각형 연결선  # 이름(또는 파일 이름)에 이 낱말이 든 시험만
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runTests } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const filters = process.argv.slice(2);
const files = (await fs.readdir(here)).filter((f) => f.endsWith('.test.mjs')).sort();
const tests = [];
for (const f of files) {
  const mod = await import(pathToFileURL(path.join(here, f)).href);
  for (const t of mod.default ?? []) tests.push({ ...t, file: f });
}
const failed = await runTests(tests, { area: '도형 전수', filters });
process.exit(failed ? 1 : 0);
