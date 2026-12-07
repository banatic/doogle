// 환경 변수 → 서버 설정. 모든 값은 기본값이 있어 테스트에서는 일부만 덮어쓴다.

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  webRoot: string;
  /** 공유 링크를 만들 때 쓰는 바깥 주소. 비어 있으면 요청의 Host 로 짐작한다. */
  publicBaseUrl: string;
  shareTtlDays: number;
  maxDocBytes: number;
  maxOpBytes: number;
  /** 공유 데이터 전체 한도(바이트). 넘으면 새 공유·새 op 를 받지 않는다 */
  maxTotalBytes: number;
  /** 연결 하나가 초당 보낼 수 있는 op 수(순간 최대는 4배) */
  opsPerSecond: number;
  /** 이보다 큰 연산은 JSONL 줄에 넣지 않고 따로 파일로 둔다. */
  inlineOpMaxBytes: number;
  /** 쉼표로 구분한 IP/CIDR. 이 주소에서 온 연결만 X-Forwarded-* 를 믿는다. */
  trustProxy: string[];
  createPerHour: number;
  wsConnectPerMinute: number;
  presencePerSecond: number;
  /** CSP connect-src 에 더할 출처(예: AI 도우미 API). */
  cspConnectExtra: string[];
  /** API 의 CORS 허용 출처. '*' 이면 모두(토큰이 Bearer 라 쿠키 탈취 위험은 없다). */
  corsOrigins: string[];
  authTimeoutMs: number;
  heartbeatMs: number;
  /** 느린 소켓에 쌓인 송신 버퍼가 이보다 크면 끊는다. */
  maxBufferedBytes: number;
  gcIntervalMs: number;
  version: string;
}

const MiB = 1024 * 1024;

function num(env: NodeJS.ProcessEnv, key: string, def: number): number {
  const v = env[key];
  if (v === undefined || v.trim() === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`환경 변수 ${key} 값이 숫자가 아니다: ${v}`);
  return n;
}

function list(env: NodeJS.ProcessEnv, key: string, def: string[]): string[] {
  const v = env[key];
  if (v === undefined) return def;
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, version = '0.0.0'): Config {
  return {
    host: env.HOST || '0.0.0.0',
    port: num(env, 'PORT', 8787),
    dataDir: env.DATA_DIR || '/data',
    webRoot: env.WEB_ROOT || '/app/web',
    publicBaseUrl: (env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),
    shareTtlDays: num(env, 'SHARE_TTL_DAYS', 30),
    maxDocBytes: num(env, 'MAX_DOC_BYTES', 50 * MiB),
    // 문서 통째 op 는 문서를 base64 로 싣는다(4/3배) — 올릴 수 있는 문서는 op 로도 보낼 수 있어야 한다
    maxOpBytes: num(env, 'MAX_OP_BYTES', Math.ceil((num(env, 'MAX_DOC_BYTES', 50 * MiB) * 4) / 3) + 2 * MiB),
    maxTotalBytes: num(env, 'MAX_TOTAL_BYTES', 20 * 1024 * MiB),
    opsPerSecond: num(env, 'RATE_OPS_PER_SECOND', 50),
    inlineOpMaxBytes: num(env, 'INLINE_OP_MAX_BYTES', 1 * MiB),
    trustProxy: list(env, 'TRUST_PROXY', []),
    createPerHour: num(env, 'RATE_CREATE_PER_HOUR', 30),
    wsConnectPerMinute: num(env, 'RATE_WS_PER_MINUTE', 60),
    presencePerSecond: num(env, 'RATE_PRESENCE_PER_SECOND', 20),
    cspConnectExtra: list(env, 'CSP_CONNECT_EXTRA', []),
    corsOrigins: list(env, 'CORS_ORIGINS', ['*']),
    authTimeoutMs: num(env, 'AUTH_TIMEOUT_MS', 10_000),
    heartbeatMs: num(env, 'HEARTBEAT_MS', 25_000),
    maxBufferedBytes: num(env, 'MAX_BUFFERED_BYTES', 256 * MiB),
    gcIntervalMs: num(env, 'GC_INTERVAL_MS', 6 * 60 * 60 * 1000),
    version,
  };
}
