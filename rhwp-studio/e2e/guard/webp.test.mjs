// 교차 결함 — WebP 그림. 엔진은 받은 바이트·확장자를 그대로 BinData 에 담고, WebP 는 HWP 그림 형식에 없다.
// 에이전트 hub 는 WebP 를 거절한다. 화면 넣기 길(리본·붙여 넣기·끌어다 놓기)은 PNG 로 바꿔 담아야 한다.
import { ensureFixtures, insertImageViaRibbon, listPictures, pasteImage, dropFile, pageToClient } from '../picture/lib.mjs';
import { Checks, newDoc, realErrors, sleep, T, typeText, waitFor } from './lib.mjs';

/** 초점 문서 insertPicture 호출의 확장자·바이트 머리를 기록한다(확인용). */
async function recordInserts(ed) {
  await ed.page.evaluate(() => {
    const w = window.__docHub.focused.wasm;
    window.__inserts = [];
    const orig = w.insertPicture.bind(w);
    w.insertPicture = (...a) => {
      const d = a[4];
      window.__inserts.push({ ext: a[9], head: String.fromCharCode(...d.subarray(0, 4)), webpTag: String.fromCharCode(...d.subarray(8, 12)) });
      return orig(...a);
    };
  });
}
const inserts = (ed) => ed.page.evaluate(() => window.__inserts ?? []);

export default [
  T('WebP: 리본·붙여 넣기·끌어다 놓기 모두 PNG 로 바꿔 문서에 담는다', async ({ ed, browser }) => {
    const c = new Checks();
    const fx = await ensureFixtures(browser);
    await newDoc(ed);
    await typeText(ed, 'webp');
    await recordInserts(ed);
    await insertImageViaRibbon(ed, fx.webp, { page: 0, x: 200, y: 250 });
    await ed.page.keyboard.press('Escape');
    await sleep(200);
    // 붙여 넣기: 본문을 눌러 캐럿을 두고
    const p = await pageToClient(ed, 0, 120, 110);
    await ed.page.mouse.click(p.x, p.y);
    await sleep(150);
    const n1 = (await listPictures(ed)).length;
    await pasteImage(ed, fx.webp, 'image/webp');
    await waitFor(async () => (await listPictures(ed)).length > n1, 15_000, '붙여 넣은 그림').catch((e) => c.ok(false, e.message));
    // 끌어다 놓기(확인 창이 뜨면 넣기)
    const n2 = (await listPictures(ed)).length;
    const q = await pageToClient(ed, 0, 150, 400);
    await dropFile(ed, fx.webp, 'image/webp', q.x, q.y);
    const ok = await ed.page.waitForSelector('.modal-overlay .dialog-btn-primary', { visible: true, timeout: 5000 }).catch(() => null);
    c.ok(ok, '놓기 확인 창');
    if (ok) await ok.click();
    await waitFor(async () => (await listPictures(ed)).length > n2, 15_000, '끌어다 놓은 그림').catch((e) => c.ok(false, e.message));
    const rec = await inserts(ed);
    console.log(`      [관찰] insertPicture 호출=${JSON.stringify(rec)}`);
    c.eq(rec.length, 3, '세 길 모두 그림을 넣었다');
    for (const [i, r] of rec.entries()) {
      c.eq(r.ext, 'png', `${i}번째 넣기의 확장자`);
      c.ok(r.head.endsWith('PNG') && r.webpTag !== 'WEBP', `${i}번째 넣기의 바이트는 PNG 여야 한다: ${JSON.stringify(r)}`);
    }
    c.eq(realErrors(ed.takeConsoleErrors()), [], '콘솔 오류');
    c.done();
  }, { timeoutMs: 240_000 }),
];
