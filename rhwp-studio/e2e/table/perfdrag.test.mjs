// 여러 쪽 문서(10/50/100쪽) 안의 표에서 끌기·키 반복 조절이 프레임마다 엔진 적용(구역 전체 재조판)으로 멈추지 않는가.
// 그림 영역에서 찾은 "끄는 동안 mousemove 마다 엔진 적용 → 69쪽 문서에서 프레임당 1.1초" 와 같은 꼴을 표에서 잰다.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables, cellClientRect, healthy,
  press, sleep, OUT_DIR, undoDepth,
} from './lib.mjs';

/** 맨 위에 3×3 표가 있고 그 아래로 글이 이어져 대략 pages 쪽이 되는 문서를 만들어 연다. */
export async function openLongDocWithTable(ed, pages) {
  await newBlankDoc(ed);
  await insertTableByGrid(ed, 3, 3);
  const bytes = await ed.page.evaluate((pages) => {
    const w = window.__W;
    const line = '표 성능 시험 문단입니다. 가나다라마바사아자차카타파하 0123456789 ';
    const paras = pages * 34;
    w.runInBatch(() => {
      const start = w.getParagraphCount(0);
      for (let i = 0; i < paras; i++) {
        const p = start - 1 + i;
        w.insertText(0, p, 0, line);
        w.splitParagraph(0, p, line.length);
      }
    });
    return Array.from(w.exportHwp());
  }, pages);
  await fs.mkdir(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `long-${pages}.hwp`);
  await fs.writeFile(file, Buffer.from(bytes));
  await ed.openDocument(file);
  await sleep(500);
}

async function frameLatencies(ed, steps) {
  const out = [];
  for (const step of steps) {
    const t0 = Date.now();
    await step();
    await ed.alive('끌기 한 걸음', 30_000);
    out.push(Date.now() - t0);
  }
  return out;
}

function sizedTest(pages) {
  return {
    name: `${pages}쪽 문서 — 표 통째 끌기·화살표 옮기기·Ctrl+화살표 반복·경계선 끌기 지연`,
    timeoutMs: 420_000,
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        await openLongDocWithTable(ed, pages);
        const st0 = await editorState(ed);
        c.note(`쪽 ${st0.pages}`);
        console.log(`    ${pages}쪽 목표 → 실제 ${st0.pages}쪽`);
        const [t] = await bodyTables(ed);
        // 1) 경계선 끌기(놓을 때 한 번 적용이 맞다) — 끄는 동안 지연
        const r0 = await cellClientRect(ed, 0, t.para, t.ci, 0);
        const bx = r0.x + r0.w;
        await ed.page.mouse.move(bx, r0.cy); await sleep(100);
        await ed.page.mouse.down();
        const borderLat = await frameLatencies(ed, Array.from({ length: 6 }, (_, i) => () => ed.page.mouse.move(bx + (i + 1) * 5, r0.cy)));
        const t1 = Date.now();
        await ed.page.mouse.up();
        await ed.alive('경계 놓기', 30_000);
        const borderDrop = Date.now() - t1;
        // 2) 표 통째 끌기: Esc → 표 안 눌러 끌기
        const r1 = await cellClientRect(ed, 0, t.para, t.ci, 4);
        await ed.page.mouse.click(r1.cx, r1.cy);
        await press(ed, 'Escape');
        const depthBeforeMove = await undoDepth(ed);
        await ed.page.mouse.move(r1.cx, r1.cy); await sleep(100);
        await ed.page.mouse.down();
        const moveLat = await frameLatencies(ed, Array.from({ length: 6 }, (_, i) => () => ed.page.mouse.move(r1.cx + (i + 1) * 6, r1.cy + (i + 1) * 4)));
        const t2 = Date.now();
        await ed.page.mouse.up();
        await ed.alive('표 놓기', 30_000);
        const moveDrop = Date.now() - t2;
        const depthAfterMove = await undoDepth(ed);
        // 3) 표 개체 선택 상태에서 화살표 이동 5번(키 반복)
        const st = await editorState(ed);
        const offBefore = await ed.page.evaluate((p, ci) => window.__W.getTableProperties(0, p, ci).horzOffset, t.para, t.ci).catch(() => null);
        let arrowMs = -1;
        if (st.tableObj) {
          var dA0 = await undoDepth(ed);
          const t3 = Date.now();
          // 키를 누르고 있을 때처럼(OS 키 반복) 키 입력 5개를 한꺼번에 보낸다 — 처리 중에 쌓인다
          await Promise.all(Array.from({ length: 5 }, () => ed.page.keyboard.down('ArrowRight')));
          await ed.page.keyboard.up('ArrowRight');
          await ed.alive('화살표 이동', 60_000);
          arrowMs = Date.now() - t3;
          var dA1 = await undoDepth(ed);
        }
        const tNow = (await bodyTables(ed))[0];
        const offAfter = await ed.page.evaluate((p, ci) => window.__W.getTableProperties(0, p, ci).horzOffset, tNow.para, tNow.ci).catch(() => null);
        c.note(`화살표 5번 가로 오프셋 ${offBefore} → ${offAfter}`);
        if (offBefore !== null && offAfter !== null && st.tableObj) c.ok(offAfter > offBefore, `화살표 5번으로 표가 오른쪽으로 옮겨졌다 (${offBefore} → ${offAfter})`);
        // 4) F5 + Ctrl+→ 5번(키 반복)
        const wBefore = await ed.page.evaluate((p, ci) => window.__W.getCellProperties(0, p, ci, 0).width, tNow.para, tNow.ci);
        const r2 = await cellClientRect(ed, 0, tNow.para, tNow.ci, 0);
        await ed.page.mouse.click(r2.x + 6, r2.cy);
        await press(ed, 'Escape');
        await ed.page.mouse.click(r2.x + 6, r2.cy);
        await press(ed, 'F5');
        const dC0 = await undoDepth(ed);
        const t4 = Date.now();
        await ed.page.keyboard.down('Control');
        await Promise.all(Array.from({ length: 5 }, () => ed.page.keyboard.down('ArrowRight')));
        await ed.page.keyboard.up('ArrowRight');
        await ed.page.keyboard.up('Control');
        await ed.alive('Ctrl+→ 5번', 60_000);
        const ctrlMs = Date.now() - t4;
        const dC1 = await undoDepth(ed);
        await press(ed, 'Escape');
        await healthy(ed, c, '끝', 30_000);
        const wAfter = await ed.page.evaluate((p, ci) => window.__W.getCellProperties(0, p, ci, 0).width, tNow.para, tNow.ci);
        c.ok(wAfter > wBefore, `Ctrl+→ 5번으로 첫 칸이 넓어졌다 (${wBefore} → ${wAfter})`);
        const line = `경계 끄는 중 ${borderLat.join(',')} / 놓기 ${borderDrop} | 표 끄는 중 ${moveLat.join(',')} / 놓기 ${moveDrop} (되돌리기 ${depthBeforeMove}→${depthAfterMove}) | 화살표 5번 ${arrowMs} | Ctrl+→ 5번 ${ctrlMs}`;
        console.log(`    ${pages}쪽: ${line}`);
        c.note(line);
        c.ok(Math.max(...borderLat) < 1000, `경계 끄는 중 프레임 1초 미만 (${borderLat.join(',')})`);
        c.ok(Math.max(...moveLat) < 1000, `표 끄는 중 프레임 1초 미만 (${moveLat.join(',')})`);
        c.ok(depthAfterMove - depthBeforeMove <= 1, `표 끌기 한 번은 되돌리기 한 단계 (${depthBeforeMove}→${depthAfterMove})`);
        // 키 반복 5번이 엔진 적용 5번이 되지 않아야 한다(프레임에 모아 한두 번). 한 번 적용 비용 자체는
        // 구역 전체 쪽 나누기라 쪽 수에 비례한다(놓기 시간과 같은 크기) — 시간은 기록만 하고 느슨하게 본다.
        if (arrowMs >= 0) c.ok(dA1 - dA0 <= 2, `화살표 5번 → 엔진 적용 2번 이하 (되돌리기 ${dA0}→${dA1})`);
        c.ok(dC1 - dC0 <= 2, `Ctrl+→ 5번 → 엔진 적용 2번 이하 (되돌리기 ${dC0}→${dC1})`);
        c.ok(arrowMs < 0 || arrowMs < Math.max(2500, moveDrop * 3), `화살표 5번이 놓기 3번 시간 안 (${arrowMs}ms, 놓기 ${moveDrop}ms)`);
        c.ok(ctrlMs < Math.max(2500, moveDrop * 3), `Ctrl+→ 5번이 놓기 3번 시간 안 (${ctrlMs}ms, 놓기 ${moveDrop}ms)`);
      });
      c.done();
    },
  };
}

export const tests = [sizedTest(10), sizedTest(50), sizedTest(100)];
