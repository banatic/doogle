// 에이전트 영역 E2E 도우미 — 실제 hub + 실제 화면(헤드리스 Chrome) + 대본(scripted) provider.
// 실제 모델 provider 는 절대 부르지 않는다. 대본은 시험이 `agent.script = async (p) => …` 로 갈아 끼운다.
//
//   const env = await startEnv();                 // 서버(7725) + 브라우저
//   const s = await env.session();                // hub + 화면 하나
//   await s.openDocument(F('table-001.hwp'));
//   s.agent.script = async ({ callTool, say }) => { … };
//   const turn = await s.send('표를 고쳐 줘');
//   await env.close();
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, sleep, startStudio, waitFor } from '../lib/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, '..', '..', '..');
export const FIXTURES = path.join(REPO, 'doogle-agent', 'eval', '.fixtures');
export const F = (name) => path.join(FIXTURES, name);
export const SHOTS = path.join(REPO, 'rhwp-studio', 'e2e', 'screenshots', 'agent');
export const PORT = Number(process.env.E2E_PORT || 7725);
export { sleep, waitFor, assert };

const { openSession } = await import(new URL('../../../doogle-agent/eval/lib/session.mjs', import.meta.url).href);

/** 대본 provider — 턴마다 `agent.script` 를 부른다. 대본이 없으면 "네." 로 끝낸다. */
export function scriptedProvider() {
  const agent = {
    id: 'claude-sdk',
    label: 'Claude (대본)',
    script: null,
    turns: 0,
    detect: async () => ({ available: true, models: [{ id: 'default', label: '기본값', default: true }] }),
    async runTurn(p) {
      agent.turns++;
      const say = (text) => { p.emit({ kind: 'text_delta', text }); p.emit({ kind: 'text_done' }); };
      const rev = async () => (await p.callTool('get_document_info', {})).result?.revision;
      const call = async (name, args = {}) => p.callTool(name, args);
      /** 쓰기 — 지금 revision 을 붙여 부르고, 실패하면 던진다 */
      const write = async (name, args = {}) => {
        const r = await p.callTool(name, { expectedRevision: await rev(), ...args });
        if (!r.ok) throw new Error(`${name} 실패: ${JSON.stringify(r.error)}`);
        return r.result;
      };
      if (typeof agent.script === 'function') await agent.script({ ...p, say, rev, call, write });
      else say('네.');
      return { messages: [] };
    },
  };
  return agent;
}

/** 대본이 멈춰 서는 자리 — 시험이 풀어 준다 */
export function gates() {
  const map = new Map();
  return {
    hold: (name) => new Promise((resolve) => { map.set(name, resolve); }),
    async release(name, timeoutMs = 20_000) {
      await waitFor(() => map.has(name), timeoutMs, `대본이 ${name} 에 닿지 않았습니다`);
      const go = map.get(name); map.delete(name); go();
    },
    reached: (name) => map.has(name),
    releaseAll() { for (const go of map.values()) go(); map.clear(); },
  };
}

export async function startEnv({ log = () => {} } = {}) {
  const studio = await startStudio({ port: PORT, log });
  let browser;
  try { browser = await launchBrowser(); } catch (e) { await studio.stop(); throw e; }
  const sessions = [];
  return {
    studio, browser,
    async session(opts = {}) {
      const agent = opts.provider ?? scriptedProvider();
      const s = await openSession({ browser, studioUrl: studio.url, provider: agent, mode: 'agent', log: () => {}, beforeLoad: opts.beforeLoad ?? null });
      sessions.push(s);
      return wrap(s, agent);
    },
    async close() {
      for (const s of sessions) await s.close().catch(() => {});
      await browser.close().catch(() => {});
      await studio.stop().catch(() => {});
    },
  };
}

/** 세션에 확인 도우미를 붙인다 */
function wrap(s, agent) {
  const { page } = s;
  const out = Object.assign(s, {
    agent,
    /** 화면이 살아 있는가 — 5초 안에 다음 그림 틀이 오지 않으면 던진다 */
    async alive(label = '', budgetMs = 5000) {
      let timer;
      const started = Date.now();
      try {
        await Promise.race([
          page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(true)))),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`화면 멈춤(${budgetMs}ms 무응답) — ${label}`)), budgetMs); }),
        ]);
      } finally { clearTimeout(timer); }
      return Date.now() - started;
    },
    takeErrors() { return s.consoleErrors.splice(0); },
    /** 화면 안 실행기를 바로 부른다(사이드바 대화와 같은 길: origin sidebar). mode 기본 full */
    exec(name, args = {}, ctx = {}) {
      return page.evaluate(async (n, a, c) => {
        const rt = window.__doogleRuntime;
        if (!rt) return { ok: false, error: { code: 'NO_RUNTIME', message: '__doogleRuntime 없음' } };
        try { return await rt.executeTool(n, a, { origin: 'sidebar', threadId: 'e2e', mode: 'full', ...c }); }
        catch (e) { return { ok: false, error: { code: 'THREW', message: String(e?.stack ?? e) } }; }
      }, name, args, ctx);
    },
    /** 지금 revision (실행기 기준) */
    async rev() {
      const r = await s.tool('get_document_info');
      if (!r.ok) throw new Error(`get_document_info: ${JSON.stringify(r.error)}`);
      return r.result.revision;
    },
    /** hub 를 거친 쓰기(검증 포함) — 지금 revision 을 붙인다 */
    async w(name, args = {}) {
      return s.tool(name, { expectedRevision: await out.rev(), ...args });
    },
    /** 문서 상태 지문 — 구조 덤프(전체 글·표·머리말) + HWP 바이트 해시 */
    async snapshot() {
      const text = await s.structure();
      const bytes = await page.evaluate(() => {
        try {
          const w = window.__wasm;
          const b = (w?.exportHwp ? w.exportHwp() : w?.doc?.exportHwp());
          let h = 0x811c9dc5;
          for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193) >>> 0; }
          return { len: b.length, h };
        } catch (e) { return { err: String(e) }; }
      });
      return { text, bytes, hash: createHash('sha1').update(text).digest('hex').slice(0, 12) };
    },
    /** 열린 문서 탭들 — {id, name, focused, hash, paras, first} (hash 는 HWP 바이트 FNV) */
    docs() {
      return page.evaluate(() => {
        const hub = window.__docHub;
        if (!hub) return [];
        return hub.sessions.map((s) => {
          let hash = null; let paras = null; let first = null;
          try {
            const b = s.wasm.exportHwp();
            let h = 0x811c9dc5;
            for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193) >>> 0; }
            hash = `${b.length}:${h}`;
            const d = s.wasm.doc ?? s.wasm;
            paras = Number(d.getParagraphCount(0));
            const len = Number(d.getParagraphLength(0, 0));
            const raw = len > 0 ? String(d.getTextRange(0, 0, 0, Math.min(len, 40))) : '';
            try { const j = JSON.parse(raw); first = typeof j === 'string' ? j : j?.text ?? raw; } catch { first = raw; }
          } catch (e) { hash = `ERR ${e}`; }
          return { id: s.id, name: s.wasm.fileName, focused: hub.focused === s, disposed: s.disposed, hash, paras, first };
        });
      });
    },
    /** 문서 탭을 눌러 초점을 옮긴다 (이름의 앞부분으로 찾는다) */
    async clickTab(name) {
      const box = await page.evaluate((n) => {
        const t = [...document.querySelectorAll('.dg-doctab')].find((x) => x.querySelector('.dg-doctab-label')?.textContent?.includes(n));
        if (!t) return null;
        const r = t.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }, name);
      if (!box) throw new Error(`탭 ${name} 이 없습니다`);
      await page.mouse.click(box.x, box.y);
      await sleep(400);
    },
    /** 문서 탭의 닫기 단추를 누른다. 확인 창이 뜨면 discard(저장 안 함 쪽) 단추를 누른다. 누른 단추 글을 돌려준다 */
    async closeTab(name, choice = /저장 안|저장하지 않|버리|닫기/) {
      const box = await page.evaluate((n) => {
        const t = [...document.querySelectorAll('.dg-doctab')].find((x) => x.querySelector('.dg-doctab-label')?.textContent?.includes(n));
        const c = t?.querySelector('.dg-doctab-close');
        if (!c) return null;
        const r = c.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }, name);
      if (!box) throw new Error(`탭 ${name} 의 닫기 단추가 없습니다`);
      await page.mouse.move(box.x, box.y);
      await page.mouse.click(box.x, box.y);
      await sleep(500);
      const buttons = await page.evaluate(() => [...document.querySelectorAll('.modal-overlay button, dialog[open] button')].map((b) => b.textContent?.trim() ?? ''));
      const pick = buttons.find((t) => choice.test(t));
      if (pick) {
        await page.evaluate((txt) => [...document.querySelectorAll('.modal-overlay button, dialog[open] button')].find((b) => b.textContent?.trim() === txt)?.click(), pick);
        await sleep(500);
      }
      return { buttons, pick: pick ?? null };
    },
    /** 사이드바 상태 */
    sidebar() {
      return page.evaluate(() => ({
        busy: !!document.querySelector('.dg-send-stop'),
        notices: [...document.querySelectorAll('.dg-notice')].map((n) => n.textContent?.trim()),
        errors: [...document.querySelectorAll('.dg-notice-error')].map((n) => n.textContent?.trim()),
        turns: document.querySelectorAll('.dg-turn').length,
      }));
    },
  });
  return out;
}

/** 한 시험 몸통을 돌리며 세션 콘솔 오류를 모은다 */
export function noErrors(s, label) {
  const errs = s.takeErrors().filter((e) => !/favicon|DevTools|Failed to load resource: the server responded with a status of 404/.test(e));
  assert.deepEqual(errs, [], `${label}: 콘솔 오류 ${JSON.stringify(errs).slice(0, 1500)}`);
}

/** 시간 재기 */
export async function timed(fn) {
  const t = Date.now();
  const r = await fn();
  return { r, ms: Date.now() - t };
}
