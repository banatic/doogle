// 공유(동시 편집) E2E — 진짜 공유 서버 + 편집기 창 둘(A·B)로 같은 문서를 동시에 고쳐 수렴하는지 본다.
//
//   node rhwp-studio/e2e/share/run.mjs            # 전체
//   node rhwp-studio/e2e/share/run.mjs 실행취소     # 이름에 이 낱말이 든 시험만
//
// 공유 서버는 share-server/dist 를 그대로 띄운다(먼저 `cd share-server && npm run build`).
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, openEditor, REPO_ROOT, E2E_DIR, sleep, startStudio, waitFor } from '../lib/harness.mjs';

const STUDIO_PORT = Number(process.env.E2E_PORT || 7741);
const SHARE_PORT = Number(process.env.E2E_SHARE_PORT || 7791);
const SHARE_URL = `http://127.0.0.1:${SHARE_PORT}`;
const SHOTS = path.join(E2E_DIR, 'screenshots', 'share');
const filters = process.argv.slice(2);

function httpOk(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => { req.destroy(); resolve(false); });
  });
}

async function startShareServer() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'doogle-share-e2e-'));
  const entry = path.join(REPO_ROOT, 'share-server', 'dist', 'src', 'index.js');
  let child = null;
  let tail = '';
  const launch = async () => {
    child = spawn(process.execPath, [entry], {
      cwd: path.join(REPO_ROOT, 'share-server'),
      env: { ...process.env, PORT: String(SHARE_PORT), HOST: '127.0.0.1', DATA_DIR: dataDir, PUBLIC_BASE_URL: SHARE_URL, WEB_ROOT: path.join(dataDir, 'no-web') },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    child.stdout.on('data', (d) => { tail = (tail + d).slice(-3000); });
    child.stderr.on('data', (d) => { tail = (tail + d).slice(-3000); });
    try {
      await waitFor(() => httpOk(`${SHARE_URL}/api/health`), 20_000, '공유 서버 시작');
    } catch (e) {
      child.kill();
      throw new Error(`${e.message}
${tail}`);
    }
  };
  const kill = async () => {
    const c = child;
    if (!c) return;
    child = null;
    c.kill();
    await new Promise((r) => { c.once('exit', r); setTimeout(r, 2000); });
  };
  process.once('exit', () => { try { child?.kill(); } catch { /* 끝남 */ } });
  await launch();
  return {
    /** 같은 데이터로 서버를 내렸다 다시 켠다(NAS 재부팅 흉내) — 꺼진 동안 할 일을 받는다 */
    async restart(whileDown) {
      await kill();
      if (whileDown) await whileDown();
      await launch();
    },
    async stop() {
      await kill();
      await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

// ─── 페이지 도우미 ─────────────────────────────────────

const PRELUDE = `
  const __s = window.__docHub?.focused;
  const ih = __s?.engine?.inputHandler ?? window.__inputHandler;
  const wasm = __s?.wasm ?? window.__wasm;
`;
async function inPage(ed, fn, arg) {
  return ed.page.evaluate(new Function('fnSrc', 'arg', `${PRELUDE}
    const f = (0, eval)('(' + fnSrc + ')');
    return f(ih, wasm, arg);`), fn.toString(), arg ?? null);
}

async function bodyText(ed) {
  return inPage(ed, (ih, wasm) => {
    const out = [];
    for (let s = 0; s < wasm.getSectionCount(); s++) {
      for (let p = 0; p < wasm.getParagraphCount(s); p++) {
        const len = wasm.getParagraphLength(s, p);
        out.push(len ? wasm.getTextRange(s, p, 0, len) : '');
      }
    }
    return out.join('\n');
  });
}

// 문서 모델 지문(documentModelDigest)은 메모리 신원을 섞어 같은 바이트를 두 번 열어도 달라진다 —
// 창끼리 견줄 수 없다. 대신 HWPX 저장 바이트를 견준다(같은 문서면 같은 바이트, 확인함).
async function docDigest(ed) {
  return ed.page.evaluate(async () => {
    const w = window.__docHub?.focused?.wasm ?? window.__wasm;
    // HWP 내보내기는 고친 적 없는 부분에 원래 레코드 캐시를 다시 쓴다 — 편집 이력에 따라 바이트가 달라질 수 있어
    // 내용(서식·조판 포함)을 다 적는 HWPX 로 견준다.
    const bytes = w.exportHwpx();
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return [...h].map((x) => x.toString(16).padStart(2, '0')).join('');
  });
}

async function run(ed, id) {
  await ed.page.evaluate((cmd) => { void window.rhwpStudio.automation.execute(cmd, {}, { allowDialog: true }); }, id);
  await sleep(300);
}

async function clickPrimary(ed) {
  await ed.page.evaluate(() => {
    const btns = [...document.querySelectorAll('.modal-overlay .dialog-btn-primary')];
    btns.at(-1)?.click();
  });
}

async function clickInBody(ed) {
  const p = await inPage(ed, (ih) => {
    const sc = ih.container.querySelector('#scroll-content');
    const zoom = ih.viewportManager.getZoom();
    const r = sc.getBoundingClientRect();
    return { x: r.left + ih.virtualScroll.getPageLeftResolved(0, sc.clientWidth) + 120 * zoom, y: r.top + ih.virtualScroll.getPageOffset(0) + 110 * zoom };
  });
  await ed.page.mouse.click(p.x, p.y);
  await sleep(150);
}

async function chord(ed, mod, k) {
  await ed.page.keyboard.down(mod);
  await ed.page.keyboard.press(k);
  await ed.page.keyboard.up(mod);
  await sleep(120);
}

async function hideSidebar(ed) {
  const btn = await ed.page.$('.dg-panel-toggle');
  const open = await ed.page.evaluate(() => { const p = document.getElementById('side-panel-host'); return !!p && !p.hidden; });
  if (open && btn) { await btn.click(); await sleep(300); }
}

async function openPair(browser, studioUrl) {
  const a = await openEditor(browser, studioUrl, { localStorage: { 'doogle.share.serverUrl': SHARE_URL, 'doogle.share.displayName': 'A' } });
  const b = await openEditor(browser, studioUrl, { localStorage: { 'doogle.share.serverUrl': SHARE_URL, 'doogle.share.displayName': 'B' } });
  // 두글 모드는 시작할 때 문서를 열지 않는다(빈 화면) — A 만 새 문서를 만든다
  await run(a, 'file:new-doc');
  await waitFor(() => a.page.evaluate(() => !!window.__docHub?.focused?.ready), 60_000, '빈 문서 준비');
  await sleep(500);
  for (const ed of [a, b]) await hideSidebar(ed);
  // A: 글을 조금 쓰고 공유를 시작한다
  await clickInBody(a);
  await a.page.keyboard.type('Hello', { delay: 10 });
  await sleep(300);
  await run(a, 'file:share');
  await clickPrimary(a);
  await waitFor(() => a.page.evaluate(() => !!document.querySelector('.share-link-input')), 20_000, '공유 링크 표시');
  const link = await a.page.evaluate(() => document.querySelector('.share-link-input').value);
  const viewLink = await a.page.evaluate(() => document.querySelectorAll('.share-link-input')[1]?.value);
  await a.page.evaluate(() => document.querySelector('.modal-overlay .dialog-btn-primary')?.click()); // 닫기
  // B: 링크로 들어간다
  await run(b, 'file:share-join');
  await b.page.type('.modal-overlay input[type=url]', link);
  await clickPrimary(b);
  await waitFor(async () => (await bodyText(b)) === 'Hello', 30_000, 'B 가 공유 문서를 연다');
  await hideSidebar(b);
  await sleep(800);
  return { a, b, link, viewLink, browser, studioUrl, server };
}

async function converged(a, b, what, timeoutMs = 20_000) {
  let last = [];
  try {
    await waitFor(async () => {
      last = [await bodyText(a), await bodyText(b)];
      return last[0] === last[1];
    }, timeoutMs, what, 200);
  } catch (e) {
    throw new Error(`${e.message}\n  A=${JSON.stringify(last[0])}\n  B=${JSON.stringify(last[1])}`);
  }
  return last[0];
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }

/** 두 창의 문서를 HWPX 로 내보내 풀어 둔다(다를 때 견주어 보려고) */
async function dumpPair(a, b, tag) {
  const { execFileSync } = await import('node:child_process');
  for (const [n, ed] of [['A', a], ['B', b]]) {
    const b64 = await ed.page.evaluate(() => {
      const w = window.__docHub?.focused?.wasm ?? window.__wasm;
      const bytes = w.exportHwpx();
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    });
    const dir = path.join(SHOTS, `dump-${tag}-${n}`);
    await fs.mkdir(dir, { recursive: true });
    const zip = path.join(dir, 'doc.hwpx');
    await fs.writeFile(zip, Buffer.from(b64, 'base64'));
    try { execFileSync('unzip', ['-oq', zip, '-d', dir]); } catch { /* 풀기 실패는 무시 — doc.hwpx 는 남는다 */ }
  }
  console.log(`      풀어 둔 곳: ${path.join(SHOTS, `dump-${tag}-{A,B}`)}`);
}

// ─── 시험 ──────────────────────────────────────────

const tests = [
  {
    name: '링크로 들어가 같은 문서를 본다',
    async run({ a, b, link }) {
      assert(/\/s\/[A-Za-z0-9_-]+#t=/.test(link), `링크 모양: ${link}`);
      assert(await bodyText(b) === 'Hello', 'B 가 A 의 글을 본다');
      assert(await docDigest(a) === await docDigest(b), '처음부터 같은 파일이어야 한다');
    },
  },
  {
    name: '한쪽 타자가 다른 쪽에 나타난다',
    async run({ a, b }) {
      await chord(a, 'Control', 'End');
      await a.page.keyboard.type(' world', { delay: 15 });
      const text = await converged(a, b, 'A 의 타자가 B 에');
      assert(text === 'Hello world', `결과: ${text}`);
    },
  },
  {
    name: '둘이 동시에 다른 자리에 쓰면 둘 다 남고 같은 문서가 된다',
    async run({ a, b }) {
      await clickInBody(b);
      await chord(b, 'Control', 'Home');
      await chord(a, 'Control', 'End');
      await Promise.all([
        a.page.keyboard.type('ABCDEFGH', { delay: 25 }),
        b.page.keyboard.type('12345678', { delay: 25 }),
      ]);
      const text = await converged(a, b, '동시 타자 수렴');
      for (const piece of ['ABCDEFGH', '12345678', 'Hello']) assert(text.includes(piece), `"${piece}" 가 남아야 한다: ${text}`);
      const [da, db] = [await docDigest(a), await docDigest(b)];
      if (da !== db) await dumpPair(a, b, 'concurrent');
      if (da && db) assert(da === db, `문서 모델 지문이 같아야 한다 ${da} ≠ ${db}`);
    },
  },
  {
    name: '같은 문단에 동시에 쓰면 내 캐럿이 남의 글에 밀리지 않는다',
    async run({ a, b }) {
      await chord(a, 'Control', 'End');
      await a.page.keyboard.type(' tail', { delay: 10 });
      await converged(a, b, '준비');
      // B 는 문단 끝, A 는 문단 앞에서 동시에
      await chord(b, 'Control', 'End');
      await chord(a, 'Control', 'Home');
      await Promise.all([
        a.page.keyboard.type('<<', { delay: 40 }),
        b.page.keyboard.type('>>', { delay: 40 }),
      ]);
      const text = await converged(a, b, '같은 문단 동시 타자');
      assert(text.startsWith('<<'), `A 의 글은 문단 앞: ${text}`);
      assert(text.endsWith('>>'), `B 의 글은 문단 끝(캐럿이 따라갔어야 한다): ${text}`);
    },
  },
  {
    name: '엔터·지우기·굵게가 같게 반영된다',
    async run({ a, b }) {
      await chord(a, 'Control', 'End');
      await a.page.keyboard.press('Enter');
      await a.page.keyboard.type('line2', { delay: 10 });
      await a.page.keyboard.down('Shift');
      await a.page.keyboard.press('Home');
      await a.page.keyboard.up('Shift');
      await chord(a, 'Control', 'b');
      await a.page.keyboard.press('End');
      await a.page.keyboard.press('Backspace');
      const text = await converged(a, b, '엔터·지우기');
      assert(text.endsWith('\nline'), `결과: ${JSON.stringify(text)}`);
      const [da, db] = [await docDigest(a), await docDigest(b)];
      if (da && db) assert(da === db, `서식까지 같아야 한다(문서 지문) ${da} ≠ ${db}`);
    },
  },
  {
    name: '실행 취소(문서 통째)도 상대에게 같게 반영된다',
    async run({ a, b }) {
      await chord(b, 'Control', 'End');
      await b.page.keyboard.type('ZZZ', { delay: 10 });
      await converged(a, b, '준비');
      await chord(b, 'Control', 'z');
      await sleep(500);
      const text = await converged(a, b, '실행 취소 반영', 30_000);
      assert(!text.includes('ZZZ'), `실행 취소한 글이 양쪽에서 사라져야 한다: ${JSON.stringify(text)}`);
      const [da, db] = [await docDigest(a), await docDigest(b)];
      if (da && db) assert(da === db, `문서 지문 ${da} ≠ ${db}`);
    },
  },
];

// ─── 캐럿 공유 ─────────────────────────────────────

/** 내 캐럿(.caret)의 #scroll-content 안 위치 */
async function ownCaret(ed) {
  return ed.page.evaluate(() => {
    const c = document.querySelector('#scroll-content .caret');
    return c ? { left: parseFloat(c.style.left), top: parseFloat(c.style.top) } : null;
  });
}

/** 이 창에 그려진 남의 캐럿 */
async function remoteCaret(ed) {
  return ed.page.evaluate(() => {
    const c = document.querySelector('.share-remote-caret');
    return c ? { left: parseFloat(c.style.left) + 1, top: parseFloat(c.style.top), name: c.textContent, color: c.style.background } : null;
  });
}

tests.push(
  {
    name: '캐럿 공유 — 상대 캐럿이 이름표와 함께 같은 자리에 보인다',
    async run({ a, b }) {
      await chord(b, 'Control', 'End');
      await b.page.keyboard.press('ArrowLeft');
      await b.page.keyboard.press('ArrowLeft');
      await sleep(200);
      const mine = await ownCaret(b);
      let seen = null;
      await waitFor(async () => {
        seen = await remoteCaret(a);
        return seen && Math.abs(seen.left - mine.left) < 2 && Math.abs(seen.top - mine.top) < 2;
      }, 5000, 'A 에 B 의 캐럿', 100).catch(() => {});
      assert(seen, 'A 에 B 의 캐럿이 없다');
      assert(seen.name === 'B', `이름표: ${seen.name}`);
      assert(Math.abs(seen.left - mine.left) < 2 && Math.abs(seen.top - mine.top) < 2, `자리: B 화면 ${JSON.stringify(mine)}, A 화면 ${JSON.stringify(seen)}`);
    },
  },
  {
    name: '캐럿 공유 — 내가 상대 캐럿 앞에 글을 넣으면 상대 캐럿이 글자와 함께 밀린다',
    async run({ a, b }) {
      await sleep(300);
      const before = await remoteCaret(a);
      // B 캐럿이 든 문단(마지막 문단) 첫머리에
      await chord(a, 'Control', 'End');
      await a.page.keyboard.press('Home');
      await a.page.keyboard.type('WWWW', { delay: 20 });
      await converged(a, b, '준비');
      await sleep(500);
      const after = await remoteCaret(a);
      const bOwn = await ownCaret(b);
      assert(after.left > before.left + 5 || after.top > before.top, `밀려야 한다: 전 ${JSON.stringify(before)}, 뒤 ${JSON.stringify(after)}`);
      assert(Math.abs(after.left - bOwn.left) < 2 && Math.abs(after.top - bOwn.top) < 2, `B 자기 화면과 같아야 한다: B ${JSON.stringify(bOwn)}, A ${JSON.stringify(after)}`);
    },
  },
  {
    name: '캐럿 공유 — 상대 선택 영역이 상대 색으로 보이고, 나가면 사라진다',
    async run({ a, b }) {
      await b.page.keyboard.down('Shift');
      await b.page.keyboard.press('Home');
      await b.page.keyboard.up('Shift');
      await waitFor(() => a.page.evaluate(() => document.querySelectorAll('.share-remote-cursors > div:not(.share-remote-caret)').length > 0), 5000, 'A 에 B 의 선택 영역');
      await a.screenshot(path.join(SHOTS, 'remote-cursor-A.png')).catch(() => {});
      await b.page.keyboard.press('End');
      await waitFor(() => a.page.evaluate(() => document.querySelectorAll('.share-remote-cursors > div:not(.share-remote-caret)').length === 0), 5000, '선택 풀림');
    },
  },
);

tests.push({
  name: '보기 링크 — 들어와 같은 문서를 보지만 고칠 수 없고, 편집자의 글은 계속 들어온다',
  async run({ a, b, viewLink, browser, studioUrl }) {
    const v = await openEditor(browser, studioUrl, { localStorage: { 'doogle.share.serverUrl': SHARE_URL, 'doogle.share.displayName': 'V' } });
    try {
      await run(v, 'file:share-join');
      await v.page.type('.modal-overlay input[type=url]', viewLink);
      await clickPrimary(v);
      const want = await bodyText(a);
      await waitFor(async () => (await bodyText(v)) === want, 30_000, 'V 가 문서를 연다');
      await hideSidebar(v);
      await sleep(500);
      // 타자·지우기·엔터 모두 먹지 않는다
      await clickInBody(v);
      await v.page.keyboard.type('NOPE', { delay: 10 });
      await v.page.keyboard.press('Backspace');
      await v.page.keyboard.press('Enter');
      await sleep(600);
      assert(await bodyText(v) === want, `보기 전용인데 문서가 바뀌었다: ${JSON.stringify(await bodyText(v))}`);
      // 메뉴 명령(굵게)으로 고쳐도 되돌린다
      await chord(v, 'Control', 'a');
      await run(v, 'format:bold');
      await sleep(600);
      assert(await docDigest(v) === await docDigest(a), '메뉴로 고친 것도 되돌려야 한다');
      // 편집자 글은 들어온다
      await chord(a, 'Control', 'End');
      await a.page.keyboard.type('Q', { delay: 10 });
      await waitFor(async () => (await bodyText(v)) === (await bodyText(a)), 10_000, 'V 가 편집을 받는다');
      assert(!(await bodyText(b)).includes('NOPE'), 'B 에도 보기 전용 편집이 가면 안 된다');
    } finally {
      await v.close().catch(() => {});
    }
  },
});

tests.push({
  name: '서버가 재시작돼도(끊긴 동안 쓴 글 포함) 다시 붙어 같은 문서가 된다',
  async run({ a, b, server }) {
    await server.restart(async () => {
      await sleep(500);
      await chord(a, 'Control', 'End');
      await a.page.keyboard.type('OFF1', { delay: 15 });
      await chord(b, 'Control', 'Home');
      await b.page.keyboard.type('OFF2', { delay: 15 });
    });
    const text = await converged(a, b, '재시작 뒤 수렴', 60_000);
    assert(text.includes('OFF1') && text.includes('OFF2'), `끊긴 동안 쓴 글이 남아야 한다: ${JSON.stringify(text)}`);
    assert(text.split('OFF1').length === 2 && text.split('OFF2').length === 2, `두 번 들어가면 안 된다: ${JSON.stringify(text)}`);
    assert(await docDigest(a) === await docDigest(b), '파일이 같아야 한다');
  },
});

const selected = filters.length ? tests.filter((t) => filters.some((w) => t.name.includes(w))) : tests;
const studio = await startStudio({ port: STUDIO_PORT });
const server = await startShareServer();
const browser = await launchBrowser();
let failed = 0;
let pair = null;
try {
  pair = await openPair(browser, studio.url);
  for (const t of selected) {
    const started = Date.now();
    try {
      await t.run(pair);
      console.log(`PASS  ${t.name}  (${Date.now() - started}ms)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${t.name}  (${Date.now() - started}ms)\n      ${String(e?.stack ?? e).split('\n').slice(0, 10).join('\n      ')}`);
      for (const [n, ed] of [['A', pair.a], ['B', pair.b]]) {
        await ed.screenshot(path.join(SHOTS, `FAIL-${n}-${t.name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}.png`)).catch(() => {});
      }
    }
  }
  for (const [n, ed] of [['A', pair.a], ['B', pair.b]]) {
    const errs = ed.takeConsoleErrors().filter((m) => !/favicon|DevTools/.test(m));
    if (errs.length) { console.log(`콘솔 오류 ${n}:\n  ${errs.slice(0, 8).join('\n  ')}`); }
  }
} catch (e) {
  failed++;
  console.log(`준비 실패: ${String(e?.stack ?? e).split('\n').slice(0, 12).join('\n  ')}`);
  if (pair) for (const [n, ed] of [['A', pair.a], ['B', pair.b]]) await ed.screenshot(path.join(SHOTS, `SETUP-${n}.png`)).catch(() => {});
} finally {
  await browser.close().catch(() => {});
  await server.stop().catch(() => {});
  await studio.stop().catch(() => {});
}
console.log(`\n공유 영역: ${selected.length - failed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
