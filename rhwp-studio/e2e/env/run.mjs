// 환경 조건 행렬 E2E 전체 실행 — 조건마다 편집기 화면을 열고 동작을 차례로 돌려 조건 × 동작 표를 찍는다.
//
//   node rhwp-studio/e2e/env/run.mjs                 # 전체
//   node rhwp-studio/e2e/env/run.mjs 3쪽 기준        # 조건 이름에 이 낱말이 든 조건만
//   node rhwp-studio/e2e/env/run.mjs --act=1,5c      # 동작 이름이 이것으로 시작하는 동작만
//
// 서버는 한 번 띄운다. 흉내 배율(CDP Emulation) 조건은 브라우저 하나를 나눠 쓰고, 진짜 배율 조건은
// `--force-device-scale-factor` 로 브라우저를 따로 띄운다. 동작 하나가 실패하면 그 화면을 버리고 새로 열어 다음 동작을 돈다.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  SHOTS, reposition, ensureMagentaPng, ensureMultiPageDoc, launchEnvBrowser, openCondition, saveShot, capture, startEnvStudio,
} from './lib.mjs';
import { ACTIONS, CONDITIONS } from './matrix.test.mjs';

const args = process.argv.slice(2);
const actFilter = (args.find((a) => a.startsWith('--act=')) ?? '').slice(6).split(',').filter(Boolean);
const filters = args.filter((a) => !a.startsWith('--'));
const conds = filters.length ? CONDITIONS.filter((c) => filters.some((w) => c.name.includes(w))) : CONDITIONS;

const studio = await startEnvStudio();
let emuBrowser = null;
const results = [];
const t0 = Date.now();
try {
  emuBrowser = await launchEnvBrowser();
  const fx = { png: await ensureMagentaPng() };
  const doc = await ensureMultiPageDoc(emuBrowser, studio.url);
  for (const C of conds) {
    const acts = actFilter.length ? C.actions.filter((a) => actFilter.some((f) => a.startsWith(f))) : C.actions;
    if (!acts.length) continue;
    let browser = emuBrowser;
    let own = null;
    if (C.cond.realDpr) { own = await launchEnvBrowser({ realDpr: C.cond.dpr, width: C.cond.w, height: C.cond.h }); browser = own; }
    let ed = null;
    try {
      for (const a of acts) {
        const tag = `${C.name}-${a}`.replace(/\s+/g, '_');
        const started = Date.now();
        try {
          if (!ed) ed = await openCondition(browser, studio.url, C.cond, doc);
          else await reposition(ed); // 앞 동작이 화면을 옮겼어도 조건의 스크롤 자리에서 시작한다
          await Promise.race([
            ACTIONS[a]({ ed, fx, tag }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('동작 시간 초과(120초)')), 120_000)),
          ]);
          results.push({ cond: C.name, act: a, ok: true });
          console.log(`PASS  [${C.name}] ${a}  (${Date.now() - started}ms)`);
        } catch (e) {
          results.push({ cond: C.name, act: a, ok: false, err: String(e?.message ?? e) });
          console.log(`FAIL  [${C.name}] ${a}  (${Date.now() - started}ms)\n      ${String(e?.stack ?? e).split('\n').slice(0, 12).join('\n      ')}`);
          try { if (ed) await saveShot(await capture(ed, { park: false }), `FAIL-${tag}`); } catch { /* 멈춤 */ }
          await ed?.close();
          ed = null; // 다음 동작은 새 화면에서
        }
      }
    } finally {
      await ed?.close();
      if (own) await own.close().catch(() => {});
    }
  }
} finally {
  await emuBrowser?.close().catch(() => {});
  await studio.stop().catch(() => {});
}

// 조건 × 동작 표
const actNames = Object.keys(ACTIONS);
const rows = [...new Set(results.map((r) => r.cond))];
const used = actNames.filter((a) => results.some((r) => r.act === a));
const head = `| 조건 | ${used.join(' | ')} |`;
const lines = [head, `|${'---|'.repeat(used.length + 1)}`];
for (const c of rows) {
  lines.push(`| ${c} | ${used.map((a) => { const r = results.find((x) => x.cond === c && x.act === a); return r ? (r.ok ? 'PASS' : 'FAIL') : '-'; }).join(' | ')} |`);
}
console.log(`\n${lines.join('\n')}`);
const failed = results.filter((r) => !r.ok);
console.log(`\n환경 영역: ${results.length - failed.length} PASS / ${failed.length} FAIL (전체 ${results.length}, ${Math.round((Date.now() - t0) / 1000)}초)`);
for (const f of failed) console.log(`  FAIL [${f.cond}] ${f.act}\n      ${f.err.split('\n').join('\n      ')}`);
await fs.mkdir(SHOTS, { recursive: true });
await fs.writeFile(path.join(SHOTS, 'results.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);
