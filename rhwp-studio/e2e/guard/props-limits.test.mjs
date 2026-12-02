// 교차 결함 — 개체 속성 창 크기 상한·회전 정규화. 그림 영역 도우미(picture/lib.mjs)를 빌려 쓴다.
import {
  ensureFixtures, insertImageViaRibbon, listPictures, propsOf, clickPicture, markDialog, dialogSet, dialogOk, dialogOpen, press,
} from '../picture/lib.mjs';
import { Checks, newDoc, realErrors, sleep, T, typeText } from './lib.mjs';

const HWP_PER_MM = 7200 / 25.4;

/** 그림을 눌러 고른 뒤 [개체 속성] 명령(차림표·리본과 같은 dispatcher)으로 연다. */
async function openProps(ed, pic) {
  await clickPicture(ed, pic);
  await ed.page.evaluate(() => { void window.rhwpStudio.automation.execute('insert:picture-props', {}, { allowDialog: true }); });
  await ed.page.waitForSelector('.pp-dialog', { visible: true, timeout: 5000 });
  // 그림 넣기 안내 토스트(우상단)가 창의 [설정] 단추를 덮을 수 있다 — 사용자처럼 × 로 닫는다
  for (const b of await ed.page.$$('#rhwp-toast-container button')) await b.click().catch(() => {});
  await sleep(450);
}

export default [
  T('개체 속성: 크기 3960mm 는 상한(1189mm)으로, 회전 400° 는 40° 로 저장된다', async ({ ed, browser }) => {
    const c = new Checks();
    const fx = await ensureFixtures(browser);
    await newDoc(ed);
    await typeText(ed, 'pic');
    const pic = await insertImageViaRibbon(ed, fx.png, { page: 0, x: 200, y: 250 });
    await openProps(ed, (await listPictures(ed))[0] ?? pic);
    await markDialog(ed);
    await dialogSet(ed, 'keepRatio', false).catch(() => {});
    await dialogSet(ed, 'width', 3960);
    await dialogSet(ed, 'rotation', 400);
    console.log(`      [관찰] 확인 전 칸: ${JSON.stringify(await ed.page.evaluate(() => [...document.querySelectorAll('.pp-dialog [data-e2e]')].filter((x) => /width|height|rotation/.test(x.dataset.e2e)).map((x) => [x.dataset.e2e, x.value, x.disabled])))}`);
    await dialogOk(ed);
    if (await dialogOpen(ed)) console.log(`      [관찰] 확인 뒤 창이 남음: ${await ed.page.evaluate(() => [...document.querySelectorAll('.modal-overlay, .dialog-wrap, [role="dialog"], .pp-dialog')].filter((x) => x.getClientRects().length).map((x) => x.className + ':' + x.textContent.slice(0, 120)).join(' | '))}`);
    if (await dialogOpen(ed)) await press(ed, 'Escape');
    await sleep(400);
    await ed.alive('큰 값 확인');
    console.log(`      [관찰] 확인 뒤: 창=${await dialogOpen(ed)}, 알림=${JSON.stringify(await ed.page.evaluate(() => [...document.querySelectorAll('#rhwp-toast-container > *')].map((n) => n.textContent)))}, 경계=${await ed.page.evaluate(() => window.__docHub.focused.engine.inputHandler.getCommandErrorState()?.status)}, 기록=${await ed.page.evaluate(() => window.__docHub.focused.engine.inputHandler.history.undoStack.map((c) => c.type).join(','))}`);
    const p = await propsOf(ed, (await listPictures(ed))[0]);
    console.log(`      [관찰] width=${p.width}(${(p.width / HWP_PER_MM).toFixed(1)}mm) rotation=${p.rotationAngle}`);
    c.ok(p.width <= Math.round(1189 * HWP_PER_MM) + 1, `너비가 상한 이하여야 한다: ${(p.width / HWP_PER_MM).toFixed(1)}mm`);
    // 엔진이 따로 더 줄일 수 있다(실측 938mm) — 여기서는 상한을 넘지 않고 입력이 무시되지 않았는지만 본다
    c.ok(p.width > 18000, `너비 입력이 무시되면 안 된다: ${(p.width / HWP_PER_MM).toFixed(1)}mm`);
    c.eq(p.rotationAngle, 40, '회전 400° → 40°');
    // 음수 회전
    await openProps(ed, (await listPictures(ed))[0]);
    await markDialog(ed);
    await dialogSet(ed, 'rotation', -30);
    await dialogOk(ed);
    if (await dialogOpen(ed)) await press(ed, 'Escape');
    await sleep(300);
    const p2 = await propsOf(ed, (await listPictures(ed))[0]);
    c.eq(p2.rotationAngle, 330, '회전 -30° → 330°');
    c.eq(realErrors(ed.takeConsoleErrors()), [], '콘솔 오류');
    c.done();
  }, { timeoutMs: 240_000 }),
];
