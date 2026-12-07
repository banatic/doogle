// 클라이언트 주소 판별(믿는 프록시 뒤)과 주소별 속도 제한.

import { BlockList, isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';

function normalize(ip: string): string {
  // IPv4-mapped IPv6(::ffff:1.2.3.4) → 1.2.3.4
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return m ? m[1] : ip;
}

export class ProxyTrust {
  private list = new BlockList();
  private any = false;

  constructor(entries: string[]) {
    for (const raw of entries) {
      const e = raw.trim();
      if (!e) continue;
      if (e === 'loopback') {
        this.list.addSubnet('127.0.0.0', 8, 'ipv4');
        this.list.addAddress('::1', 'ipv6');
        continue;
      }
      if (e === 'private') {
        this.list.addSubnet('10.0.0.0', 8, 'ipv4');
        this.list.addSubnet('172.16.0.0', 12, 'ipv4');
        this.list.addSubnet('192.168.0.0', 16, 'ipv4');
        this.list.addSubnet('fc00::', 7, 'ipv6');
        continue;
      }
      const [addr, bits] = e.split('/');
      const fam = isIP(addr);
      if (!fam) throw new Error(`TRUST_PROXY 항목을 읽을 수 없다: ${e}`);
      const type = fam === 6 ? 'ipv6' : 'ipv4';
      if (bits !== undefined) this.list.addSubnet(addr, Number(bits), type);
      else this.list.addAddress(addr, type);
      this.any = true;
    }
    this.any = this.any || entries.some((e) => e === 'loopback' || e === 'private');
  }

  trusts(ip: string): boolean {
    if (!this.any) return false;
    const n = normalize(ip);
    const fam = isIP(n);
    if (!fam) return false;
    return this.list.check(n, fam === 6 ? 'ipv6' : 'ipv4');
  }

  /** 믿는 프록시를 거쳐 왔으면 X-Forwarded-For 를 오른쪽부터 보아 처음 나오는 믿지 않는 주소. */
  clientIp(req: IncomingMessage): string {
    const remote = normalize(req.socket.remoteAddress || '');
    if (!this.trusts(remote)) return remote;
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff.join(',') : xff || '';
    const hops = raw.split(',').map((s) => normalize(s.trim())).filter(Boolean);
    for (let i = hops.length - 1; i >= 0; i--) {
      if (!isIP(hops[i])) break;
      if (!this.trusts(hops[i])) return hops[i];
    }
    return hops[0] && isIP(hops[0]) ? hops[0] : remote;
  }

  /** 믿는 프록시가 알려 준 원래 스킴·호스트(공유 링크 만들 때만 쓴다). */
  forwardedOrigin(req: IncomingMessage): string {
    const remote = normalize(req.socket.remoteAddress || '');
    const trusted = this.trusts(remote);
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0].trim();
    const proto = (trusted && first(req.headers['x-forwarded-proto'])) || 'http';
    const host = (trusted && first(req.headers['x-forwarded-host'])) || req.headers.host || 'localhost';
    const safeProto = proto === 'https' ? 'https' : 'http';
    const safeHost = /^[A-Za-z0-9.\-:[\]]+$/.test(host) ? host : 'localhost';
    return `${safeProto}://${safeHost}`;
  }
}

/** 토큰 버킷. key(보통 IP)마다 capacity 개까지, 초당 refillPerSec 개씩 찬다. */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private capacity: number,
    private refillPerSec: number,
  ) {}

  take(key: string, n = 1): boolean {
    if (this.capacity <= 0) return true; // 0 = 제한 없음
    const now = Date.now();
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: this.capacity, at: now };
      this.buckets.set(key, b);
    } else {
      b.tokens = Math.min(this.capacity, b.tokens + ((now - b.at) / 1000) * this.refillPerSec);
      b.at = now;
    }
    if (b.tokens < n) return false;
    b.tokens -= n;
    return true;
  }

  /** 가득 찬 버킷은 기억할 필요가 없다. */
  sweep(): void {
    const now = Date.now();
    for (const [k, b] of this.buckets) {
      if (b.tokens + ((now - b.at) / 1000) * this.refillPerSec >= this.capacity) this.buckets.delete(k);
    }
  }
}
