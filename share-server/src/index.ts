// 두글 공유 편집 서버 진입점.

import { readFileSync } from 'node:fs';
import { loadConfig } from './config.js';
import { createApp } from './app.js';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
const cfg = loadConfig(process.env, pkg.version);
const app = createApp(cfg);

const port = await app.listen();
console.log(`[share-server] ${pkg.version} — :${port} (DATA_DIR=${cfg.dataDir}, WEB_ROOT=${cfg.webRoot})`);
if (!cfg.publicBaseUrl) console.warn('[share-server] PUBLIC_BASE_URL 이 비어 있다 — 링크 주소를 요청 Host 로 짐작한다');

let stopping = false;
async function shutdown(sig: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[share-server] ${sig} — 종료 중`);
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  await app.close().catch((e) => console.error(e));
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
