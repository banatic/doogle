// 편집 오류 경계·교차 결함 영역 E2E 전체 실행.
//
//   node rhwp-studio/e2e/guard/run.mjs            # 전체
//   node rhwp-studio/e2e/guard/run.mjs 막힘        # 이름(또는 파일 이름)에 이 낱말이 든 시험만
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
const failed = await runTests(tests, { area: '편집 오류 경계·교차 결함', filters });
process.exit(failed ? 1 : 0);
