// 웹 편집기(rhwp-studio 빌드 결과) 정적 제공 + 보안 헤더.
// /s/<shareId> 같은 앱 경로는 두글 화면(doogle.html, 없으면 index.html)으로 돌려준다(SPA). 토큰은 # 뒤에 있어 서버에 오지 않는다.

import { createReadStream, promises as fsp } from 'node:fs';
import * as path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Config } from './config.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.hwp': 'application/x-hwp',
  '.hwpx': 'application/hwp+zip',
};

/**
 * 웹 편집기용 CSP.
 * - script: 'self' + 'wasm-unsafe-eval'(WASM 엔진·CanvasKit). index.html 의 인라인 스크립트는
 *   upstream 이 이미 theme-init.js / locale-init.js 로 뺐다(#1444) — 'unsafe-inline' 불필요.
 * - style: 'unsafe-inline' — index.html 과 편집기 코드가 style 속성을 많이 쓴다.
 * - font/connect: cdn.jsdelivr.net — 한글 웹폰트(HCR돋움, 함초롬바탕 등)를 jsDelivr 에서 받는다.
 *   셀프 호스팅 빌드(RHWP_DISABLE_EXTERNAL_WEBFONTS=1)면 지워도 된다.
 * - worker: 'self' blob: — 가져오기/양식 워커.
 */
export function buildCsp(cfg: Config): string {
  const connect = ["'self'", 'https://cdn.jsdelivr.net'];
  if (cfg.publicBaseUrl) {
    try {
      const u = new URL(cfg.publicBaseUrl);
      connect.push(`${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}`);
    } catch {
      /* 무시 */
    }
  }
  connect.push(...cfg.cspConnectExtra);
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data: blob: https://cdn.jsdelivr.net",
    `connect-src ${connect.join(' ')}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "media-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function commonSecurityHeaders(res: ServerResponse, cfg: Config): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  if (cfg.publicBaseUrl.startsWith('https://')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
}

export class StaticSite {
  private root: string;
  private csp: string;

  constructor(private cfg: Config) {
    this.root = path.resolve(cfg.webRoot);
    this.csp = buildCsp(cfg);
  }

  private entry: string | null = null;

  /** 앱 화면 HTML — 두글 셸(doogle.html)이 있으면 그것, 없으면 rhwp 기본(index.html) */
  private async appEntry(): Promise<string> {
    if (this.entry === null) {
      const st = await fsp.stat(path.join(this.root, 'doogle.html')).catch(() => null);
      this.entry = st?.isFile() ? 'doogle.html' : 'index.html';
    }
    return this.entry;
  }

  async handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    res.setHeader('Content-Security-Policy', this.csp);
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');

    let rel: string;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (rel.includes('\0') || rel.includes('\\')) {
      res.writeHead(400).end();
      return;
    }
    rel = path.posix.normalize(rel);
    if (rel === '/') rel = '/' + (await this.appEntry());
    else if (rel.endsWith('/')) rel += 'index.html';
    let file = path.join(this.root, rel);
    if (!file.startsWith(this.root + path.sep)) {
      res.writeHead(404).end();
      return;
    }
    let st = await fsp.stat(file).catch(() => null);
    if (st?.isDirectory()) {
      file = path.join(file, 'index.html');
      st = await fsp.stat(file).catch(() => null);
    }
    if (!st || !st.isFile()) {
      // 확장자 없는 경로(/s/<id> 등)는 앱 화면 — 두글.
      const last = rel.split('/').pop() || '';
      if (rel.startsWith('/s/') || !last.includes('.')) {
        file = path.join(this.root, await this.appEntry());
        st = await fsp.stat(file).catch(() => null);
      }
      if (!st || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('찾을 수 없습니다');
        return;
      }
    }
    const ext = path.extname(file).toLowerCase();
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const hashed = rel.startsWith('/assets/');
    res.setHeader('Content-Type', TYPES[ext] || 'application/octet-stream');
    res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304).end();
      return;
    }
    res.setHeader('Content-Length', st.size);
    if (req.method === 'HEAD') {
      res.writeHead(200).end();
      return;
    }
    res.writeHead(200);
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  }
}
