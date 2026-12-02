// 화면 나누기(문서 탭을 두 칸으로): Ctrl+\ 로 나누기, 칸을 누르면 그 칸 문서가 초점, 칸마다 타자, 칸의 마지막 탭을 닫으면 칸이 없어짐.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  checkHealthy, createDesk, key, openDeskEditor, openNative, REPO_ROOT, sleep, tabs, tempDir, typeText, waitFocusedName, waitTabCount,
} from './lib.mjs';

const S = (p) => path.join(REPO_ROOT, p);

function panes(ed) {
  return ed.page.evaluate(() => [...document.querySelectorAll('.dg-docpane')].map((p) => ({
    tabs: [...p.querySelectorAll('.dg-doctab-label')].map((l) => l.textContent),
    focused: p.dataset.focused === 'true',
    rect: (() => { const r = p.querySelector('.dg-docframe[data-active="true"] .dg-doc-view')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; })(),
  })));
}

export const tests = [
  {
    name: '화면 나누기: 두 칸에서 번갈아 누르고 치기, 칸 문서가 초점, 마지막 탭 닫으면 한 칸으로',
    async run({ browser, url }) {
      const dir = await tempDir('split');
      const a = path.join(dir, 'left.hwp');
      const b = path.join(dir, 'right.hwp');
      await fs.copyFile(S('rhwp-studio/public/samples/shift-return.hwp'), a);
      await fs.copyFile(S('rhwp-studio/public/samples/number-bullet.hwp'), b);
      const ed = await openDeskEditor(browser, url, createDesk());
      try {
        await openNative(ed, a);
        await waitFocusedName(ed, 'left.hwp');
        await openNative(ed, b);
        await waitFocusedName(ed, 'right.hwp');
        await key(ed, 'Control+Backslash');
        await sleep(800);
        let p = await panes(ed);
        assert.equal(p.length, 2, '나누기가 되지 않았습니다');
        assert.deepEqual(p.map((x) => x.tabs), [['left.hwp'], ['right.hwp']]);
        await ed.alive('나누기');
        // 왼쪽 칸 문서를 눌러 치기
        const clickPane = async (i) => {
          const r = (await panes(ed))[i].rect;
          // 유리 리본이 문서 영역 위쪽을, 떠 있는 AI 사이드바가 오른쪽 칸의 오른쪽을 덮는다 — 보이는 자리(칸 왼쪽 가운데)를 누른다
          await ed.page.mouse.click(r.x + Math.min(80, r.w / 4), r.y + r.h / 2);
          await sleep(200);
        };
        await clickPane(0);
        await waitFocusedName(ed, 'left.hwp');
        await typeText(ed, 'LEFTPANE');
        await clickPane(1);
        await waitFocusedName(ed, 'right.hwp');
        await typeText(ed, 'RIGHTPANE');
        await sleep(200);
        const counts = await ed.page.evaluate(() => window.__docHub.sessions.map((s) => [s.wasm.fileName, s.wasm.searchAllText('LEFTPANE', true, true).length, s.wasm.searchAllText('RIGHTPANE', true, true).length]));
        const left = counts.find((c) => c[0] === 'left.hwp');
        const right = counts.find((c) => c[0] === 'right.hwp');
        assert.deepEqual([left[1], left[2]], [1, 0], `왼쪽 문서: ${JSON.stringify(left)}`);
        assert.deepEqual([right[1], right[2]], [0, 1], `오른쪽 문서: ${JSON.stringify(right)}`);
        p = await panes(ed);
        assert.deepEqual(p.map((x) => x.focused), [false, true]);
        // 두 칸 모두 쪽이 그려져 있다
        const drawn = await ed.page.evaluate(() => [...document.querySelectorAll('.dg-docpane')].map((pane) => pane.querySelectorAll('.dg-docframe[data-active="true"] canvas').length));
        assert.ok(drawn.every((n) => n > 0), `칸에 그려진 쪽이 없습니다: ${drawn}`);
        // 오른쪽 칸의 탭을 닫으면(저장 안 함) 한 칸이 된다
        await key(ed, 'Control+KeyW');
        await ed.page.waitForSelector('.modal-overlay button, dialog[open] button', { timeout: 10_000 });
        await ed.page.evaluate(() => [...document.querySelectorAll('.modal-overlay button, dialog[open] button')].find((x) => /저장 안 함/.test(x.textContent)).click());
        await waitTabCount(ed, 1);
        await sleep(400);
        p = await panes(ed);
        assert.equal(p.length, 1, '칸의 마지막 탭을 닫았는데 빈 칸이 남았습니다');
        await waitFocusedName(ed, 'left.hwp');
        await typeText(ed, 'AFTER');
        await sleep(200);
        assert.equal(await ed.page.evaluate(() => window.__wasm.searchAllText('AFTER', true, true).length), 1, '한 칸으로 돌아온 뒤 친 글이 문서에 없습니다');
        assert.equal((await tabs(ed)).tabEls.filter((t) => t.selected).length, 1);
        await checkHealthy(ed, '화면 나누기');
      } finally {
        await ed.close();
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  },
];
