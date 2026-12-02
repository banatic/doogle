// 열기·닫기를 되풀이해도 자원이 쌓이지 않는가 — DOM 노드, JS 힙, WASM 메모리. (쌓이면 오래 쓰면 느려지고 멈춘다)
import assert from 'node:assert/strict';
import path from 'node:path';
import { createDesk, key, openDeskEditor, openNative, REPO_ROOT, sleep, waitFocusedName, waitTabCount, checkHealthy } from './lib.mjs';

const BIG = path.join(REPO_ROOT, 'rhwp-studio/public/samples/kps-ai.hwp');

async function measure(ed, cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  await sleep(300);
  return ed.page.evaluate(() => ({
    nodes: document.querySelectorAll('*').length,
    canvases: document.querySelectorAll('canvas').length,
    heap: performance.memory?.usedJSHeapSize ?? 0,
    wasm: window.__docHub.baseWasm.getWasmLinearMemoryBytes?.() ?? 0,
    sessions: window.__docHub.sessions.length,
  }));
}

export const tests = [
  {
    name: '큰 문서 열기·닫기 8번 되풀이 — DOM·힙·WASM 메모리가 계속 늘지 않는다',
    async run({ browser, url, log, timings }) {
      const ed = await openDeskEditor(browser, url, createDesk());
      const cdp = await ed.page.createCDPSession();
      try {
        const rows = [];
        for (let i = 0; i < 8; i++) {
          const t0 = Date.now();
          await openNative(ed, BIG);
          await waitFocusedName(ed, 'kps-ai.hwp');
          const openMs = Date.now() - t0;
          await ed.alive(`열기 ${i}`);
          await key(ed, 'Control+KeyW');
          await waitTabCount(ed, 0);
          const m = await measure(ed, cdp);
          rows.push({ i, openMs, ...m, heapMB: Math.round(m.heap / 1e6), wasmMB: Math.round(m.wasm / 1e6) });
          timings.push({ kind: 'reopen', doc: 'kps-ai.hwp', i, ms: openMs });
        }
        log(JSON.stringify(rows.map((r) => ({ i: r.i, ms: r.openMs, nodes: r.nodes, canvases: r.canvases, heapMB: r.heapMB, wasmMB: r.wasmMB }))));
        const base = rows[2];
        const last = rows.at(-1);
        assert.ok(last.nodes - base.nodes < 200, `닫은 뒤 DOM 노드가 쌓입니다: ${base.nodes} → ${last.nodes}`);
        assert.ok(last.canvases <= base.canvases, `닫은 뒤 캔버스가 쌓입니다: ${base.canvases} → ${last.canvases}`);
        assert.ok(last.heap < base.heap * 1.5 + 20e6, `JS 힙이 계속 늡니다: ${base.heapMB}MB → ${last.heapMB}MB`);
        if (base.wasm && last.wasm) assert.ok(last.wasm <= base.wasm * 1.3 + 32e6, `WASM 메모리가 계속 늡니다: ${base.wasmMB}MB → ${last.wasmMB}MB`);
        assert.ok(last.openMs < rows[0].openMs * 3 + 3000, `되풀이할수록 열기가 느려집니다: ${rows[0].openMs} → ${last.openMs}ms`);
        await checkHealthy(ed, '열기·닫기 되풀이');
      } finally {
        await cdp.detach().catch(() => {});
        await ed.close();
      }
    },
  },
];
