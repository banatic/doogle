// 여러 쪽(50쪽 넘는) 문서에서 도형·글상자·직선을 끄는 동안 메인 스레드가 멈추지 않는가.
// (그림은 끄는 동안 매 프레임 엔진에 적용해 구역 전체를 다시 조판했다 — 69쪽에서 프레임당 1.1초. 같은 꼴을 찾는다.)
// 동작: 옮기기 끌기, 크기 조절 손잡이, 회전 손잡이, 직선 끝점 끌기, 화살표 키 반복, Shift+화살표 반복.
import {
  T, Checks, inPage, newBlank, sleep, clickRibbon, pageToClient, listControls, takeLongTasks, press, undoDepth,
} from './lib.mjs';

async function paste(ed, text) {
  await ed.page.evaluate((d) => {
    const dt = new DataTransfer(); dt.setData('text/plain', d);
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
  await sleep(500);
  await ed.alive('붙여 넣기', 180_000);
}

async function draw(ed, idx, page, a, b) {
  await clickRibbon(ed, 'insert:shape', 'insert');
  await ed.page.waitForSelector('.shape-picker', { visible: true });
  await ed.page.evaluate((i) => document.querySelectorAll('.shape-picker .shape-picker-btn')[i].click(), idx);
  const p = await pageToClient(ed, page, a.x, a.y);
  const q = await pageToClient(ed, page, b.x, b.y);
  await ed.page.mouse.move(p.x, p.y); await ed.page.mouse.down();
  await ed.page.mouse.move(q.x, q.y, { steps: 4 }); await ed.page.mouse.up();
  await sleep(600);
  await ed.alive('그리기', 60_000);
}

/** 선택된 개체의 손잡이 화면 좌표 */
async function handle(ed, dir) {
  return inPage(ed, (ih, wasm, d) => {
    const h = ih.pictureObjectRenderer?.handles?.find((x) => x.dir === d);
    if (!h) return null;
    const b = ih.container.querySelector('#scroll-content').getBoundingClientRect();
    return { x: b.left + h.cx, y: b.top + h.cy };
  }, dir);
}

/** from 에서 (dx,dy) 만큼 steps 번 나눠 끈다 — 끄는 동안의 가장 긴 longtask 와 놓은 뒤를 따로 잰다. */
async function measuredDrag(ed, from, dx, dy, steps = 12) {
  const m = ed.page.mouse;
  await m.move(from.x, from.y);
  await m.down();
  await takeLongTasks(ed);
  const t0 = Date.now();
  for (let i = 1; i <= steps; i++) {
    await m.move(from.x + (dx * i) / steps, from.y + (dy * i) / steps);
    await ed.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
  }
  const during = await takeLongTasks(ed);
  const duringMs = Date.now() - t0;
  await m.up();
  await ed.alive('놓기', 60_000);
  const after = await takeLongTasks(ed);
  return {
    worstDuring: Math.round(during.reduce((x, t) => Math.max(x, t.dur), 0)),
    sumDuring: Math.round(during.reduce((x, t) => x + t.dur, 0)),
    duringMs,
    worstDrop: Math.round(after.reduce((x, t) => Math.max(x, t.dur), 0)),
  };
}

async function measuredKeys(ed, key, n, mods = []) {
  await takeLongTasks(ed);
  const t0 = Date.now();
  for (const k of mods) await ed.page.keyboard.down(k);
  for (let i = 0; i < n; i++) await ed.page.keyboard.press(key, { delay: 0 });
  for (const k of mods) await ed.page.keyboard.up(k);
  await ed.alive('키 반복', 120_000);
  const tasks = await takeLongTasks(ed);
  return { wall: Date.now() - t0, worst: Math.round(tasks.reduce((x, t) => Math.max(x, t.dur), 0)), sum: Math.round(tasks.reduce((x, t) => x + t.dur, 0)) };
}

async function selectAt(ed, page, x, y) {
  const p = await pageToClient(ed, page, x, y);
  await ed.page.mouse.click(p.x, p.y);
  await sleep(250);
  return inPage(ed, (ih) => ih.cursor.isInPictureObjectSelection());
}

export default [
  T('끌기 성능: 50쪽 넘는 문서에서 도형·직선 끌기·크기·회전·끝점·화살표 반복이 멈추지 않는다', async ({ ed }) => {
    await newBlank(ed);
    await paste(ed, Array.from({ length: 2600 }, (_, i) => `${i} 가나다라마바사 The quick brown fox jumps over`).join('\n'));
    const c = new Checks();
    const pages = await inPage(ed, (ih, wasm) => wasm.pageCount);
    c.ok(pages >= 50, `50쪽 이상이어야 한다: ${pages}`);
    // 첫 쪽에 그린다(캐럿을 문서 처음으로 — 개체가 붙는 문단이 앞이면 뒤 쪽 전부가 다시 조판 대상)
    await press(ed, 'Control', 'Home');
    await draw(ed, 1, 0, { x: 150, y: 200 }, { x: 300, y: 300 }); // 사각형
    const rect = (await listControls(ed, ['shape']))[0];
    await draw(ed, 0, 0, { x: 350, y: 220 }, { x: 500, y: 320 }); // 직선
    const line = (await listControls(ed, ['line']))[0];
    const res = {};
    // 사각형: 옮기기
    c.ok(await selectAt(ed, 0, rect.x + 12, rect.y + 12), '사각형 고르기');
    let p = await pageToClient(ed, 0, rect.x + rect.w / 2, rect.y + rect.h / 2);
    res['도형 옮기기'] = await measuredDrag(ed, p, 60, 40);
    // 크기 조절(오른쪽 아래 손잡이)
    let h = await handle(ed, 'se');
    if (h) res['도형 크기'] = await measuredDrag(ed, h, 40, 30); else c.ok(false, '크기 손잡이 없음');
    // 회전
    h = await handle(ed, 'rotate');
    if (h) res['도형 회전'] = await measuredDrag(ed, h, 60, 20); else c.ok(false, '회전 손잡이 없음');
    // 화살표 반복 — 키 하나의 적용 비용과, 한 프레임 안에 몰려 온 키 반복 10번(누르고 있을 때)의 비용을 견준다
    for (const [label, shift] of [['화살표', false], ['Shift+화살표', true]]) {
      const one = await measuredKeys(ed, 'ArrowRight', 1, shift ? ['Shift'] : []);
      const before = (await listControls(ed, ['shape']))[0];
      await takeLongTasks(ed);
      await inPage(ed, (ih, wasm, shift) => {
        for (let i = 0; i < 10; i++) ih.textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', shiftKey: shift, bubbles: true, cancelable: true }));
      }, shift);
      await ed.alive('키 반복 묶음', 120_000);
      await sleep(300);
      const burst = await takeLongTasks(ed);
      const after = (await listControls(ed, ['shape']))[0];
      const sum = Math.round(burst.reduce((x, t) => x + t.dur, 0));
      res[`${label} 1번`] = one;
      res[`${label} 반복 10번(한 프레임)`] = { sum, worst: Math.round(burst.reduce((x, t) => Math.max(x, t.dur), 0)) };
      const moved = shift ? after.w - before.w : after.x - before.x;
      c.ok(moved > 5, `${label} 반복 10번이 적용되어야 한다(변화 ${moved.toFixed(1)}px)`);
      c.ok(sum < Math.max(one.sum, 200) * 3, `${label} 반복 10번이 한 번 적용 비용(${one.sum}ms)의 3배를 넘었다: ${sum}ms — 키마다 문서에 적용한다`);
    }
    // 직선: 끝점 끌기
    const body = await pageToClient(ed, 0, 600, 110);
    await ed.page.mouse.click(body.x, body.y);
    c.ok(await selectAt(ed, 0, line.x + line.w / 2, line.y + line.h / 2), '직선 고르기');
    h = await handle(ed, 'ne');
    const d0 = await undoDepth(ed);
    if (h) res['직선 끝점'] = await measuredDrag(ed, h, 40, -30); else c.ok(false, '직선 끝점 손잡이 없음');
    const line2 = (await listControls(ed, ['line']))[0];
    c.ok(line2 && (Math.abs(line2.w - line.w) > 5 || Math.abs(line2.h - line.h) > 5), `끝점 끌기로 직선이 바뀌어야 한다: ${JSON.stringify(line)} → ${JSON.stringify(line2)}`);
    c.ok((await undoDepth(ed)) === d0 + 1, `끝점 끌기는 되돌리기 한 단계: ${d0} → ${await undoDepth(ed)}`);
    await press(ed, 'Control', 'z');
    await sleep(500);
    const line3 = (await listControls(ed, ['line']))[0];
    c.ok(line3 && Math.abs(line3.w - line.w) < 1 && Math.abs(line3.h - line.h) < 1, `되돌리면 처음 직선: ${JSON.stringify(line3)}`);
    res['직선 옮기기'] = await (async () => {
      c.ok(await selectAt(ed, 0, line3.x + line3.w / 2, line3.y + line3.h / 2), '직선 다시 고르기');
      const q = await pageToClient(ed, 0, line3.x + line3.w / 2, line3.y + line3.h / 2);
      return measuredDrag(ed, q, 30, 30);
    })();
    console.log(`    [측정] ${pages}쪽: ${JSON.stringify(res)}`);
    for (const [k, v] of Object.entries(res)) {
      if (v.worstDuring === undefined) continue; // 키는 위에서 따로 본다
      c.ok(v.worstDuring < 400, `${k}: 끄는 동안 메인 스레드를 ${v.worstDuring}ms 잡았다(기준 400ms) ${JSON.stringify(v)}`);
    }
    c.done();
  }, { timeoutMs: 15 * 60_000 }),
];
