// 무작위 조작 — 시드 고정으로 표 조작 300단계를 섞어 돌린다.
// 단계마다 멈춤·콘솔 오류·표 구조 검증(칸이 표 격자를 빈틈·겹침 없이 덮는가)·되돌리기 기록 누락 검사,
// 30단계 묶음마다 전부 되돌리기 → 묶음 처음 구조, 전부 다시 하기 → 묶음 끝 구조, hwp/hwpx 저장 → 다시 열기 같음.
import path from 'node:path';
import { promises as fs } from 'node:fs';
import {
  Checks, withEditor, newBlankDoc, insertTableByGrid, editorState, bodyTables,
  clickRibbon, clickButtonText, typeHangul, sleep, undoDepth, OUT_DIR, SHOT_DIR,
  cellClientRect, saveAndReopen,
} from './lib.mjs';

const STEPS = Number(process.env.FUZZ_STEPS || 300);

function mulberry32(a) {
  return function rnd() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 문서 전체 표 구조 지문(안쪽 표 포함, 깊이 3까지) + 격자 검증 오류 목록. */
async function snapshotTables(ed) {
  return ed.page.evaluate(() => {
    const w = window.__W;
    const errors = [];
    const txt = (r) => (typeof r === 'string' && r.startsWith('{') ? JSON.parse(r).text : r);
    function walk(sec, ppi, tablePath, depth, label, out) {
      const pj = JSON.stringify(tablePath);
      const d = w.getTableDimensionsByPath(sec, ppi, pj);
      const cover = new Array(d.rowCount * d.colCount).fill(0);
      const cells = [];
      for (let c = 0; c < d.cellCount; c++) {
        const cp = [...tablePath.slice(0, -1), { ...tablePath[tablePath.length - 1], cellIndex: c, cellParaIndex: 0 }];
        const info = w.getCellInfoByPath(sec, ppi, JSON.stringify(cp));
        if (info.rowSpan < 1 || info.colSpan < 1 || info.row + info.rowSpan > d.rowCount || info.col + info.colSpan > d.colCount) {
          errors.push(`${label}: 칸 ${c} 범위 밖 ${JSON.stringify(info)} / ${d.rowCount}x${d.colCount}`);
        } else {
          for (let r = info.row; r < info.row + info.rowSpan; r++) for (let k = info.col; k < info.col + info.colSpan; k++) cover[r * d.colCount + k] += 1;
        }
        const np = w.getCellParagraphCountByPath(sec, ppi, JSON.stringify(cp));
        const paras = [];
        for (let k = 0; k < np; k++) {
          const kp = [...tablePath.slice(0, -1), { ...tablePath[tablePath.length - 1], cellIndex: c, cellParaIndex: k }];
          const kj = JSON.stringify(kp);
          const len = w.getCellParagraphLengthByPath(sec, ppi, kj);
          paras.push(len ? txt(w.getTextInCellByPath(sec, ppi, kj, 0, len)) : '');
          if (depth < 3) {
            for (let ci = 0; ci < 4; ci++) {
              const inner = [...kp, { controlIndex: ci, cellIndex: 0, cellParaIndex: 0 }];
              try {
                const dd = w.getTableDimensionsByPath(sec, ppi, JSON.stringify(inner));
                if (dd && dd.rowCount) walk(sec, ppi, inner, depth + 1, `${label}>${c}.${k}.${ci}`, out);
              } catch { /* 표 아님 */ }
            }
          }
        }
        cells.push(`${info.row},${info.col},${info.rowSpan},${info.colSpan}:${paras.join('|').replace(/[\u0000-\u001f￼]/g, '')}`);
      }
      const bad = cover.findIndex((v) => v !== 1);
      if (bad >= 0) errors.push(`${label}: 격자 ${Math.floor(bad / d.colCount)},${bad % d.colCount} 덮임 ${cover[bad]}번 (${d.rowCount}x${d.colCount})`);
      out.push({ label, rows: d.rowCount, cols: d.colCount, cells });
    }
    const out = [];
    const secs = w.getSectionCount();
    for (let s = 0; s < secs; s++) {
      const n = w.getParagraphCount(s);
      for (let p = 0; p < n; p++) {
        for (let ci = 0; ci < 8; ci++) {
          let d;
          try { d = w.getTableDimensions(s, p, ci); } catch { continue; }
          if (!d || !d.rowCount) continue;
          try { walk(s, p, [{ controlIndex: ci, cellIndex: 0, cellParaIndex: 0 }], 1, `T${s}.${p}.${ci}`, out); } catch (e) { errors.push(`T${s}.${p}.${ci}: ${String(e).slice(0, 120)}`); }
        }
      }
    }
    // 표 지문은 위치(문단 번호) 대신 순서로 비교한다
    return { tables: out.map((t) => ({ depth: t.label.split('>').length, rows: t.rows, cols: t.cols, cells: t.cells })), errors };
  });
}

async function ensureInTable(ed, rnd) {
  const st = await editorState(ed);
  if (st.pos.parentParaIndex !== undefined && !st.cellSel && !st.tableObj) return true;
  if (st.cellSel || st.tableObj) { await ed.page.keyboard.press('Escape'); await sleep(50); }
  const tables = await bodyTables(ed);
  if (!tables.length) {
    await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('End'); await ed.page.keyboard.up('Control');
    await insertTableByGrid(ed, 2 + Math.floor(rnd() * 3), 2 + Math.floor(rnd() * 3));
    return true;
  }
  const t = tables[Math.floor(rnd() * tables.length)];
  const cellIdx = Math.floor(rnd() * t.cells);
  try {
    const r = await cellClientRect(ed, 0, t.para, t.ci, cellIdx);
    await ed.page.mouse.click(r.x + Math.min(6, r.w / 4), r.y + Math.min(8, r.h / 3));
    await sleep(80);
  } catch { return false; }
  const st2 = await editorState(ed);
  return st2.pos.parentParaIndex !== undefined;
}

const OPS = [
  ['타자', 8, async (ed, rnd) => { await ed.page.keyboard.type(['a', 'bc', 'xyz', '12', 'Q'][Math.floor(rnd() * 5)]); }],
  ['한글', 3, async (ed, rnd) => { await typeHangul(ed, ['가', '표', '한글'][Math.floor(rnd() * 3)]); }],
  ['Tab', 6, async (ed) => { await ed.page.keyboard.press('Tab'); }],
  ['Shift+Tab', 3, async (ed) => { await ed.page.keyboard.down('Shift'); await ed.page.keyboard.press('Tab'); await ed.page.keyboard.up('Shift'); }],
  ['화살표', 4, async (ed, rnd) => { await ed.page.keyboard.press(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'][Math.floor(rnd() * 4)]); }],
  ['Enter', 2, async (ed) => { await ed.page.keyboard.press('Enter'); }],
  ['Backspace', 2, async (ed) => { await ed.page.keyboard.press('Backspace'); }],
  ['줄·칸 넣기', 5, async (ed, rnd) => {
    await clickRibbon(ed, ['table:insert-row-above', 'table:insert-row-below', 'table:insert-col-left', 'table:insert-col-right'][Math.floor(rnd() * 4)], { tab: '표' });
  }],
  ['줄·칸 지우기', 3, async (ed, rnd) => {
    await clickRibbon(ed, rnd() < 0.5 ? 'table:delete-row' : 'table:delete-col', { tab: '표' });
  }],
  ['합치기', 3, async (ed, rnd) => {
    await ed.page.keyboard.press('F5');
    await ed.page.keyboard.down('Shift');
    await ed.page.keyboard.press(rnd() < 0.5 ? 'ArrowRight' : 'ArrowDown');
    await ed.page.keyboard.up('Shift');
    await clickRibbon(ed, 'table:cell-merge', { tab: '표' });
  }],
  ['나누기', 2, async (ed) => {
    await clickRibbon(ed, 'table:cell-split', { tab: '표' });
    await ed.page.waitForSelector('.dialog-wrap', { timeout: 5000 });
    await clickButtonText(ed, '나누기(D)', '.dialog-wrap');
  }],
  ['안쪽 표', 1, async (ed) => {
    const st = await editorState(ed);
    if ((st.pos.cellPath?.length ?? 0) >= 2) return 'skip';
    await insertTableByGrid(ed, 2, 2);
  }],
  ['블록 복사·붙이기', 2, async (ed, rnd) => {
    await ed.page.keyboard.press('F5');
    await ed.page.keyboard.down('Shift'); await ed.page.keyboard.press('ArrowRight'); await ed.page.keyboard.up('Shift');
    await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('c'); await ed.page.keyboard.up('Control');
    await ed.page.keyboard.press('Escape');
    await ed.page.keyboard.press(rnd() < 0.5 ? 'ArrowDown' : 'Tab');
    await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('v'); await ed.page.keyboard.up('Control');
    await sleep(100);
  }],
  ['셀 속성', 1, async (ed, rnd) => {
    await clickRibbon(ed, 'table:cell-props', { tab: '표' });
    await ed.page.waitForSelector('.tcp-dialog', { timeout: 5000 });
    await ed.page.evaluate((v) => {
      [...document.querySelectorAll('.tcp-dialog .dialog-tab')].find((x) => x.textContent?.trim() === '셀')?.click();
      const panel = document.querySelector('.tcp-dialog .dialog-tab-panel.active');
      [...panel.querySelectorAll('button')].find((x) => x.textContent?.trim() === v)?.click();
      [...document.querySelectorAll('.tcp-dialog .dialog-footer button')].find((x) => x.textContent?.trim() === '확인')?.click();
    }, ['위쪽', '가운데', '아래쪽'][Math.floor(rnd() * 3)]);
  }],
  ['칸 클릭', 3, async (ed, rnd) => {
    await ed.page.keyboard.press('Escape');
    const tables = await bodyTables(ed);
    if (!tables.length) return 'skip';
    const t = tables[Math.floor(rnd() * tables.length)];
    const r = await cellClientRect(ed, 0, t.para, t.ci, Math.floor(rnd() * t.cells));
    await ed.page.mouse.click(r.x + Math.min(6, r.w / 4), r.y + Math.min(8, r.h / 3));
  }],
];
const TOTAL_W = OPS.reduce((a, o) => a + o[1], 0);
function pick(rnd) {
  let x = rnd() * TOTAL_W;
  for (const o of OPS) { x -= o[1]; if (x <= 0) return o; }
  return OPS[0];
}

function fuzzTest(seed) {
  return {
    name: `시드 ${seed} — 표 조작 ${STEPS}단계(30단계 묶음마다 되돌리기·다시 하기·저장 왕복)`,
    timeoutMs: 1_500_000,
    async run(env) {
      const c = new Checks(this.name);
      await withEditor(env, async (ed) => {
        const rnd = mulberry32(seed);
        await newBlankDoc(ed);
        await ed.page.keyboard.type('start');
        await ed.page.keyboard.press('Enter');
        await insertTableByGrid(ed, 3, 3);
        const log = [];
        let maxMs = 0; let maxOp = '';
        let step = 0;
        // 되돌리기 기록은 스냅샷 예산(약 100개)으로 오래된 것부터 밀려난다(설계). 그래서 30단계마다 묶어
        // 그 묶음을 전부 되돌리기·다시 하기로 확인하고, 저장 → 다시 열기(기록이 비워진다)로 다음 묶음을 시작한다.
        for (let seg = 0; step < STEPS && !c.fails.length; seg++) {
          const depth0 = await undoDepth(ed);
          const fp0 = await snapshotTables(ed);
          const segEnd = Math.min(STEPS, step + 30);
          for (; step < segEnd; step++) {
            const i = step;
            const op = pick(rnd);
            const inTable = await ensureInTable(ed, rnd);
            if (!inTable && op[0] !== '칸 클릭') { log.push(`${i}:${op[0]}(표 밖)`); continue; }
            const before = await snapshotTables(ed);
            const depthBefore = await undoDepth(ed);
            const t0 = Date.now();
            let res = 'ok';
            try { res = (await op[2](ed, rnd)) ?? 'ok'; } catch (e) { res = `건너뜀(${String(e.message ?? e).slice(0, 60)})`; }
            await ed.page.evaluate(() => { document.querySelectorAll('.modal-overlay').forEach((o) => { if (o.querySelector('.dialog-wrap')) o.querySelector('.dialog-close, .dialog-footer button:last-child')?.click(); }); });
            let ms;
            try { ms = await ed.alive(`${i}단계 ${op[0]}`, 15_000) + (Date.now() - t0); } catch (e) { c.ok(false, `${i}단계 ${op[0]}: ${e.message}`); break; }
            if (ms > maxMs) { maxMs = ms; maxOp = `${i}:${op[0]}`; }
            log.push(`${i}:${op[0]}:${res}`);
            const errs = ed.takeConsoleErrors().filter((e) => !/favicon|404|hub|ERR_CONNECTION_REFUSED|WebSocket/i.test(e));
            if (errs.length) { c.ok(false, `${i}단계 ${op[0]} 콘솔 오류: ${errs.slice(0, 2).join(' / ')}`); break; }
            const snap = await snapshotTables(ed);
            if (snap.errors.length) { c.ok(false, `${i}단계 ${op[0]} 뒤 구조 오류: ${snap.errors.slice(0, 3).join(' / ')}`); break; }
            const changed = JSON.stringify(snap.tables) !== JSON.stringify(before.tables);
            const depthAfter = await undoDepth(ed);
            const typing = op[0] === '타자' || op[0] === '한글';
            if (changed && depthAfter === depthBefore && !typing) { c.ok(false, `${i}단계 ${op[0]}: 표가 바뀌었는데 되돌리기 기록이 없다 (깊이 ${depthBefore})`); break; }
          }
          if (c.fails.length) break;
          await ed.page.keyboard.press('Escape');
          const fp1 = await snapshotTables(ed);
          const depth1 = await undoDepth(ed);
          // 묶음 전부 되돌리기
          let k = 0;
          while ((await undoDepth(ed)) > depth0 && k < 80) {
            await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('z'); await ed.page.keyboard.up('Control'); k++;
          }
          await ed.alive(`묶음 ${seg} 되돌리기`, 30_000);
          const undone = await snapshotTables(ed);
          c.eq(undone.tables, fp0.tables, `묶음 ${seg}: 전부 되돌리면 묶음 처음 구조 (되돌리기 ${k}번)`);
          // 전부 다시 하기
          let j = 0;
          while ((await undoDepth(ed)) < depth1 && j < 80) {
            const b = await undoDepth(ed);
            await ed.page.keyboard.down('Control'); await ed.page.keyboard.press('y'); await ed.page.keyboard.up('Control'); j++;
            if ((await undoDepth(ed)) === b) break;
          }
          await ed.alive(`묶음 ${seg} 다시 하기`, 30_000);
          const redone = await snapshotTables(ed);
          c.eq(redone.tables, fp1.tables, `묶음 ${seg}: 전부 다시 하면 묶음 끝 구조 (다시 하기 ${j}번)`);
          const errs = ed.takeConsoleErrors().filter((e) => !/favicon|404|hub|ERR_CONNECTION_REFUSED|WebSocket/i.test(e));
          c.ok(errs.length === 0, `묶음 ${seg}: 되돌리기·다시 하기 콘솔 오류 없음 (${errs.slice(0, 2).join(' / ')})`);
          if (c.fails.length) break;
          // 저장 → 다시 열기(묶음마다 hwp·hwpx 번갈아)
          const fmt = seg % 2 === 0 ? 'hwp' : 'hwpx';
          await saveAndReopen(ed, fmt, `fuzz-${seed}`);
          await ed.alive(`${fmt} 다시 열기`, 30_000);
          const re = await snapshotTables(ed);
          c.ok(re.errors.length === 0, `묶음 ${seg} ${fmt}: 다시 연 뒤 구조 오류 없음 (${re.errors.slice(0, 2).join(' / ')})`);
          c.eq(re.tables, fp1.tables, `묶음 ${seg} ${fmt}: 저장·다시 열기 뒤 같은 구조`);
        }
        const end = await snapshotTables(ed);
        console.log(`    시드 ${seed}: 단계 ${log.length}, 표 ${end.tables.length}개(깊이 최대 ${Math.max(0, ...end.tables.map((t) => t.depth))}), 가장 느린 단계 ${maxOp} ${maxMs}ms`);
        await fs.mkdir(SHOT_DIR, { recursive: true });
        await fs.writeFile(path.join(SHOT_DIR, `fuzz-${seed}.log`), log.join('\n'));
      });
      c.done();
    },
  };
}

export const tests = [11, 22, 33, 44, 55].map(fuzzTest);
void OUT_DIR;
